import sys
import scriptengine as script_engine
import os
import time
import traceback

# --- Function to ensure the correct project is open ---
MAX_RETRIES = 3
RETRY_DELAY = 2.0 # seconds (use float for time.sleep)

class DirtyProjectSwitchError(RuntimeError):
    """Switching projects would close a project with unsaved changes.
    Must propagate to the caller -- never swallowed by the retry loop."""
    pass

class ProjectInUseError(RuntimeError):
    """The project is open in another CODESYS (this PC or another one).
    projects.open would pop the modal "The selected project is currently in
    use ... open it anyway?" and hang the watcher, so refuse up front."""
    pass

class ProjectAccessError(RuntimeError):
    """The already-primary project failed an access probe. Refuse to close and
    reopen it automatically because that reloads the IDE project tree."""
    pass

class ProjectSwitchNotAllowedError(RuntimeError):
    """A normal tool asked for a different project than the one currently open.

    Switching closes the open project and opens another one, which rebuilds the
    IDE solution/device tree and collapses the user's project view. That must
    only happen through an explicit project-lifecycle tool (open_project /
    create_project / open_project_archive), never as a side effect of an
    ordinary tool call."""
    pass

# Explicit project-lifecycle scripts (open_project.py) set this to True before
# calling ensure_project_open. Every ordinary tool leaves it False: requesting
# another project path fails cleanly instead of silently switching the IDE.
ALLOW_PROJECT_SWITCH = globals().get('ALLOW_PROJECT_SWITCH', False)

def _project_switch_allowed():
    return bool(globals().get('ALLOW_PROJECT_SWITCH', False))

def _raise_project_switch_not_allowed(current_path, target_path):
    raise ProjectSwitchNotAllowedError(
        "Refusing to switch projects automatically: the currently open project is "
        "'%s', but this tool requested '%s'. MCP no longer closes/switches the "
        "open project (or reloads the IDE project tree) as a side effect of normal "
        "tools. Use the currently open project path, or call open_project / "
        "create_project / open_project_archive explicitly first. "
        "已阻止自动切换工程：当前打开的是 '%s'，本次工具请求的是 '%s'。"
        "普通工具不会再自动关闭/切换工程或重载项目视图；请传入当前工程路径，"
        "或先显式调用 open_project / create_project / open_project_archive。"
        % (current_path, target_path, current_path, target_path))

def check_project_lock(project_path):
    """Look at CODESYS's lock file <dir>/<name>.~u before opening.

    CODESYS writes it while a project is open (lines: user, machine, CODESYS
    PID, timestamp) and deletes it on close. Any lock it finds, live or left
    by a CODESYS that was killed, makes projects.open show a blocking
    read-only prompt (seen live on SP21, 2026-10-05). A lock from a dead
    CODESYS on this PC is stale and is removed; a live one, or one from
    another PC, makes the open refuse with the owner named.
    """
    # MetaFacture/CODESYS lock file is named <full project filename>.~u
    # (MachineTemplate.mtproj.~u, 未命名2.approj.~u). Older .project files
    # used <basename>.~u, so check both spellings instead of splitting the ext.
    base, _ = os.path.splitext(project_path)
    lock_candidates = [project_path + ".~u", base + ".~u"]
    lock = None
    for cand in lock_candidates:
        if os.path.exists(cand):
            lock = cand
            break
    if lock is None:
        return
    try:
        with open(lock, "r") as fh:
            lines = [l.strip() for l in fh.read().splitlines()]
    except Exception as read_err:
        print("WARN: Could not read lock file %s: %s" % (lock, read_err))
        return
    user = lines[0] if len(lines) > 0 else ""
    machine = lines[1] if len(lines) > 1 else ""
    try:
        pid = int(lines[2]) if len(lines) > 2 else -1
    except ValueError:
        pid = -1
    import System
    this_machine = System.Environment.MachineName
    if pid == os.getpid() and machine.lower() == this_machine.lower():
        return  # our own lock (project already loaded here)
    if machine and machine.lower() != this_machine.lower():
        raise ProjectInUseError(
            "Project '%s' is open by '%s' on PC '%s' (lock file %s). Close it there first; "
            "opening it here would only give a read-only copy." % (project_path, user, machine, lock))
    alive = False
    if pid > 0:
        try:
            proc = System.Diagnostics.Process.GetProcessById(pid)
            # MetaFacture 的进程名是 MetaFacture.exe（底层沿用 CODESYS，这里两者都认）
            _pname = proc.ProcessName.lower()
            alive = ("metafacture" in _pname) or ("codesys" in _pname)
        except Exception:
            alive = False
    if alive:
        raise ProjectInUseError(
            "Project '%s' is already open in another MetaFacture on this PC (PID %d, user '%s'). "
            "Use that instance (its MCP session; one opened by hand: attach_metafacture "
            "takes it over), or close the project there, then retry. "
            "Opening it twice would only give a read-only copy." % (project_path, pid, user, pid))
    try:
        os.remove(lock)
        print("DEBUG: Removed stale lock %s (MetaFacture PID %d is gone)." % (lock, pid))
    except Exception as rm_err:
        raise ProjectInUseError(
            "Project '%s' has a stale lock file %s from MetaFacture PID %d, which is gone, "
            "and it could not be removed (%s). Delete it by hand, then retry." % (project_path, lock, pid, rm_err))

# Basic path cleanup without excessive escaping
def clean_path(path_str):
    """Clean up a path for CODESYS scripting without excessive escaping"""
    # Simply remove any extraneous quotes
    cleaned = path_str.strip('"\'')
    print("DEBUG: Cleaned path: '%s'" % cleaned)
    return cleaned

def _ensure_project_open_slow(target_project_path):
    print("DEBUG: Ensuring project is open: %s" % target_project_path)

    # Just clean the path without adding escapes
    path_to_use = clean_path(target_project_path)

    # Normalize target path once (must match normcase+abspath used on primary_project.path)
    normalized_target_path = os.path.normcase(os.path.abspath(path_to_use))

    # Never switch away from an already-open project unless an explicit
    # lifecycle script (open_project) opted in.
    if not _project_switch_allowed():
        try:
            _existing = script_engine.projects.primary
        except Exception:
            _existing = None
        if _existing is not None:
            try:
                _existing_path = os.path.normcase(os.path.abspath(_existing.path))
            except Exception:
                _existing_path = "<unreadable>"
            if _existing_path != normalized_target_path:
                _raise_project_switch_not_allowed(_existing_path, normalized_target_path)

    for attempt in range(MAX_RETRIES):
        print("DEBUG: Ensure project attempt %d/%d for %s" % (attempt + 1, MAX_RETRIES, normalized_target_path))
        primary_project = None
        try:
            # Getting primary project might fail if CODESYS instance is unstable
            primary_project = script_engine.projects.primary
        except Exception as primary_err:
             print("WARN: Error getting primary project: %s. Assuming none." % primary_err)
             # traceback.print_exc() # Optional: Print stack trace for this error
             primary_project = None

        current_project_path = ""
        project_ok = False # Flag to check if target is confirmed primary and accessible

        if primary_project:
            try:
                # Getting path should be relatively safe if primary_project object exists
                current_project_path = os.path.normcase(os.path.abspath(primary_project.path))
                print("DEBUG: Current primary project path: %s" % current_project_path)
                if current_project_path == normalized_target_path:
                    # Found the right project as primary, now check if it's usable
                    print("DEBUG: Target project path matches primary. Checking access...")
                    try:
                         # Try a relatively safe operation to confirm object usability
                         # Getting children count is a reasonable check
                         _ = len(primary_project.get_children(False))
                         print("DEBUG: Target project '%s' is primary and accessible." % target_project_path)
                         project_ok = True
                         return primary_project # SUCCESS CASE 1: Already open and accessible
                    except Exception as access_err:
                         # Project is already primary; do NOT close/reopen it
                         # just because the access probe failed -- that would
                         # reload the IDE project view/tree.
                         raise ProjectAccessError(
                             "Project '%s' is already primary but its access check failed: %s. "
                             "Refusing to close/reopen it automatically to avoid reloading the project view." % (
                                 current_project_path, access_err))
                else:
                    # A *different* project is primary -- close it cleanly
                    # before opening the target. Without this, projects.open
                    # against a different already-primary project tends to
                    # fail (file lock contention) or pop a "project in use"
                    # modal that freezes the IDE thread, breaking every
                    # subsequent script call with 60s timeouts.
                    #
                    # NEVER save the prior primary here. Every modifying MCP
                    # tool saves explicitly after its own change, so a dirty
                    # project at switch time means changes NOBODY asked this
                    # tool to persist (stray IDE edits, another session's
                    # in-flight work). Silently saving them once rewrote a
                    # template project that was only being read as an export
                    # source (seed project, 2026-09-01). If it's dirty,
                    # refuse the switch and make the caller decide.
                    if not _project_switch_allowed():
                        _raise_project_switch_not_allowed(current_project_path, normalized_target_path)
                    print("DEBUG: Primary project is '%s', not the target '%s'. Closing it before opening target..." % (
                        current_project_path, normalized_target_path))
                    prior_dirty = None
                    try:
                        prior_dirty = bool(primary_project.dirty)
                    except Exception as dirty_err:
                        print("WARN: Could not read dirty flag of prior primary (%s). Treating it as unsaved." % dirty_err)
                        prior_dirty = True  # unknown is never clean: refuse rather than lose work
                    if prior_dirty:
                        raise DirtyProjectSwitchError(
                            "Refusing to switch projects: the currently open project '%s' has UNSAVED changes. "
                            "Save them first (save_project) or discard them (close_project with saveFirst=false), "
                            "then retry opening '%s'. ensure_project_open never saves a project on its own." % (
                                current_project_path, normalized_target_path))
                    try:
                        primary_project.close()
                        print("DEBUG: Closed prior primary '%s'." % current_project_path)
                        # Pump CODESYS so the close transition completes
                        # before we ask it to open something else.
                        try:
                            script_engine.system.delay(500)
                        except Exception:
                            pass
                    except Exception as close_err:
                        print("WARN: Failed to close prior primary project: %s -- attempting open anyway." % close_err)
                    primary_project = None # Force open target project

            except (DirtyProjectSwitchError, ProjectInUseError, ProjectSwitchNotAllowedError, ProjectAccessError):
                 # Deliberate refusal, not instability -- retrying or falling
                 # through to projects.open would defeat the guard.
                 raise
            except Exception as path_err:
                 # Failed even to get the path of the supposed primary project
                 print("WARN: Could not get path of current primary project: %s. Assuming not the target." % path_err)
                 # traceback.print_exc() # Optional: Print stack trace
                 primary_project = None # Force open target project

        # If target project not confirmed as primary and accessible, attempt to open/reopen
        if not project_ok:
            # Log clearly whether we are opening initially or reopening
            if primary_project is None and current_project_path == "":
                print("DEBUG: No primary project detected. Attempting to open target: %s" % target_project_path)
            elif primary_project is None and current_project_path != "":
                 print("DEBUG: Primary project was '%s' but failed access check or needed close. Attempting to open target: %s" % (current_project_path, target_project_path))
            else: # Includes cases where wrong project was open
                print("DEBUG: Target project not primary or initial check failed. Attempting to open/reopen: %s" % target_project_path)

            # Raises ProjectInUseError instead of letting projects.open pop
            # the blocking "currently in use" prompt.
            check_project_lock(path_to_use)
            try:
                # NoUpdates: don't auto-update libraries on open (would
                # surprise the user / change the project content).
                # We deliberately do NOT pass SilentMode: that flag opens
                # the project into the scriptengine context only and
                # leaves the IDE's project explorer empty, which makes it
                # impossible for the user to see what the MCP is operating
                # on. Without SilentMode the project appears in the IDE
                # tree like a normal File -> Open.
                update_mode = script_engine.VersionUpdateFlags.NoUpdates
                # try:
                #     update_mode = script_engine.VersionUpdateFlags.NoUpdates | script_engine.VersionUpdateFlags.SilentMode
                # except AttributeError:
                #     print("WARN: VersionUpdateFlags not found, using integer flags for open (1 | 2 = 3).")
                #     update_mode = 3 # 1=NoUpdates, 2=SilentMode

                opened_project = None
                try:
                     # The actual open call
                     print("DEBUG: Calling script_engine.projects.open('%s', update_flags=%s)..." % (target_project_path, update_mode))
                     opened_project = script_engine.projects.open(target_project_path, update_flags=update_mode)

                     if not opened_project:
                         # This is a critical failure if open returns None without exception
                         print("ERROR: projects.open returned None for %s on attempt %d" % (target_project_path, attempt + 1))
                         # Allow retry loop to continue
                     else:
                         # Open call returned *something*, let's verify
                         print("DEBUG: projects.open call returned an object for: %s" % target_project_path)
                         print("DEBUG: Pausing for stabilization after open...")
                         time.sleep(RETRY_DELAY)
                         # Re-verify: Is the project now primary and accessible?
                         recheck_primary = None
                         try:
                             recheck_primary = script_engine.projects.primary
                             print("DEBUG: Recheck primary project type: %s" % type(recheck_primary).__name__)
                         except Exception as recheck_primary_err:
                             print("WARN: Error getting primary project after reopen: %s" % recheck_primary_err)
                             traceback.print_exc() # Print full trace for primary project access issue

                         if recheck_primary:
                              recheck_path = ""
                              try: # Getting path might fail
                                  recheck_path = os.path.normcase(os.path.abspath(recheck_primary.path))
                              except Exception as recheck_path_err:
                                  print("WARN: Failed to get path after reopen: %s" % recheck_path_err)

                              if recheck_path == normalized_target_path:
                                   print("DEBUG: Target project confirmed as primary after reopening.")
                                   try: # Final sanity check
                                       _ = len(recheck_primary.get_children(False))
                                       print("DEBUG: Reopened project basic access confirmed.")
                                       return recheck_primary # SUCCESS CASE 2: Successfully opened/reopened
                                   except Exception as access_err_reopen:
                                        print("WARN: Reopened project (%s) basic access check failed: %s." % (normalized_target_path, access_err_reopen))
                                        # traceback.print_exc() # Optional
                                        # Allow retry loop to continue
                              else:
                                   print("WARN: Different project is primary after reopening! Expected '%s', got '%s'." % (normalized_target_path, recheck_path))
                                   # Allow retry loop to continue, maybe it fixes itself
                         else:
                               print("WARN: No primary project found after reopening attempt %d!" % (attempt+1))
                               # Allow retry loop to continue

                except Exception as open_err:
                     # Catch errors during the open call itself
                     print("ERROR: Exception during projects.open call on attempt %d: %s" % (attempt + 1, open_err))
                     traceback.print_exc() # Crucial for diagnosing open failures
                     # Allow retry loop to continue

            except Exception as outer_open_err:
                 # Catch errors in the flag setup etc.
                 print("ERROR: Unexpected error during open setup/logic attempt %d: %s" % (attempt + 1, outer_open_err))
                 traceback.print_exc()

        # If we didn't return successfully in this attempt, wait before retrying
        if attempt < MAX_RETRIES - 1:
            print("DEBUG: Ensure project attempt %d did not succeed. Waiting %f seconds..." % (attempt + 1, RETRY_DELAY))
            time.sleep(RETRY_DELAY)
        else: # Last attempt failed
             print("ERROR: Failed all ensure_project_open attempts for %s." % normalized_target_path)


    # If all retries fail after the loop
    raise RuntimeError("Failed to ensure project '%s' is open and accessible after %d attempts." % (target_project_path, MAX_RETRIES))
# --- End of function ---

# --- Fast path wrapper ---
# IronPython JIT-compiles a function body on its first call, and the full
# reopen/retry routine above is large enough to cost ~160 ms per script run.
# In the normal case the requested project is already the primary one, so a
# tiny wrapper answers that case itself and only calls the big function when a
# real open/switch is needed.
def ensure_project_open(target_project_path):
    _p = None
    try:
        _p = script_engine.projects.primary
    except Exception:
        _p = None
    if _p is not None:
        _cur = None
        _tgt = None
        try:
            _cur = os.path.normcase(os.path.abspath(_p.path))
        except Exception:
            _cur = None
        try:
            _tgt = os.path.normcase(os.path.abspath(clean_path(target_project_path)))
        except Exception:
            _tgt = None
        if _cur is not None and _tgt is not None and _cur == _tgt:
            try:
                _ = len(_p.get_children(False))
                return _p
            except Exception:
                pass
        else:
            # Different project (or unverifiable current path): never switch
            # automatically from an ordinary tool call.
            if not _project_switch_allowed():
                _raise_project_switch_not_allowed(
                    _cur if _cur is not None else "<unreadable>",
                    _tgt if _tgt is not None else "<invalid>")
    return _ensure_project_open_slow(target_project_path)

# Placeholder for the project file path (must be set in scripts using this snippet)
PROJECT_FILE_PATH = r"{PROJECT_FILE_PATH}"
