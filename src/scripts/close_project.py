import sys, scriptengine as script_engine, os, traceback

SAVE_FIRST = {SAVE_FIRST}

try:
    print("DEBUG: close_project script: saveFirst=%s, Project='%s'" % (SAVE_FIRST, PROJECT_FILE_PATH))
    # Only close the project that is already primary. Never open/switch to the
    # requested path just to close it (that would rebuild the IDE project tree).
    primary_project = script_engine.projects.primary
    if primary_project is None:
        print("DEBUG: No project is currently open; nothing to close.")
        print("SCRIPT_SUCCESS: No project open.")
        sys.exit(0)
    _cur = os.path.normcase(os.path.abspath(primary_project.path))
    _tgt = os.path.normcase(os.path.abspath(PROJECT_FILE_PATH))
    if _cur != _tgt:
        raise RuntimeError(
            "Refusing to close '%s': the currently open project is '%s'. "
            "close_project never switches projects; pass the open project's path or close it first." % (
                PROJECT_FILE_PATH, primary_project.path))

    dirty = False
    try:
        dirty = bool(primary_project.dirty)
    except Exception:
        pass

    if SAVE_FIRST and dirty:
        primary_project.save()
        print("DEBUG: Unsaved changes saved before close.")
    elif dirty:
        print("DEBUG: Project has unsaved changes -- closing DISCARDS them (saveFirst=False).")

    primary_project.close()
    print("Was Dirty: %s" % dirty)
    print("Saved Before Close: %s" % (SAVE_FIRST and dirty))
    print("SCRIPT_SUCCESS: Project closed.")
    sys.exit(0)
except Exception as e:
    detailed_error = traceback.format_exc()
    error_message = "Error closing project %s: %s\n%s" % (PROJECT_FILE_PATH, e, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    sys.exit(1)
