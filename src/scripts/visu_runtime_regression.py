import sys, scriptengine as script_engine, os, traceback, json, time

STEPS_JSON = {STEPS_JSON}

def _read_value(online_app, name):
    result = online_app.read_value(name)
    if result is None:
        return None
    if hasattr(result, 'value'):
        return str(result.value)
    return str(result)

def _write_value(online_app, name, value):
    value = str(value)
    written = False
    last_err = None
    if hasattr(online_app, 'set_prepared_value') and hasattr(online_app, 'write_prepared_values'):
        try:
            online_app.set_prepared_value(name, value)
            online_app.write_prepared_values()
            written = True
        except Exception as e:
            last_err = e
    if not written:
        for method_name in ('write_value', 'set_value', 'write', 'set'):
            if not hasattr(online_app, method_name):
                continue
            try:
                getattr(online_app, method_name)(name, value)
                written = True
                break
            except Exception as e:
                last_err = e
    if not written:
        raise RuntimeError("write failed for %s: %s" % (name, last_err))

_NUMERIC_PREFIXES = (
    'BOOL', 'BYTE', 'WORD', 'DWORD', 'LWORD',
    'SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT', 'ULINT',
    'REAL', 'LREAL', 'TIME', 'LTIME'
)

def _strip_type_prefix(value):
    # Online read_value returns IEC typed strings such as "DINT#4" / "REAL#45.0";
    # comparisons must not fail just because the PLC value carries its IEC type prefix.
    text = str(value).strip()
    if '#' in text:
        prefix, rest = text.split('#', 1)
        if prefix.strip().upper() in _NUMERIC_PREFIXES:
            return rest.strip()
    return text

def _norm(value):
    if value is None:
        return None
    text = _strip_type_prefix(value)
    if text.lower() in ('true', 'false'):
        return text.lower()
    try:
        return str(float(text))
    except Exception:
        return text

try:
    steps = json.loads(STEPS_JSON) if STEPS_JSON else []
    primary_project = ensure_project_open(PROJECT_FILE_PATH)
    if 'apply_application_selection' in globals():
        apply_application_selection(primary_project)
    online_app, target_app = ensure_online_connection(primary_project)
    ensure_logged_in(online_app)

    results = []
    passed = 0
    failed = 0
    for index, step in enumerate(steps):
        action = str(step.get('action', '')).lower()
        desc = str(step.get('description', ''))
        entry = {"index": index, "action": action, "description": desc, "passed": True}
        try:
            if action == 'start':
                state_before = ''
                try:
                    state_before = str(getattr(online_app, 'application_state', '')).lower()
                except Exception:
                    state_before = ''
                if 'run' in state_before:
                    entry["detail"] = "application already running (state=%s)" % state_before
                else:
                    try:
                        online_app.start()
                        entry["detail"] = "application started"
                    except Exception as start_err:
                        # Some CODESYS builds/version combos raise when start is
                        # requested during a transient run state right after login.
                        if 'run' in str(start_err).lower() or 'run' in str(getattr(online_app, 'application_state', '')).lower():
                            entry["detail"] = "application already running (%s)" % start_err
                        else:
                            raise
            elif action == 'stop':
                online_app.stop()
                entry["detail"] = "application stopped"
            elif action == 'wait':
                time.sleep(float(step.get('ms', 200)) / 1000.0)
                entry["detail"] = "waited %sms" % step.get('ms', 200)
            elif action == 'write':
                variable = str(step.get('variable', '')).strip()
                if not variable:
                    raise ValueError("write step requires variable")
                value = step.get('value', '')
                _write_value(online_app, variable, value)
                entry["variable"] = variable
                entry["value"] = str(value)
                entry["detail"] = "written"
            elif action == 'read':
                variable = str(step.get('variable', '')).strip()
                value = _read_value(online_app, variable)
                entry["variable"] = variable
                entry["actual"] = value
                entry["detail"] = "read"
            elif action == 'assert':
                variable = str(step.get('variable', '')).strip()
                expected = step.get('expected')
                actual = _read_value(online_app, variable)
                ok = False
                tolerance = step.get('tolerance')
                if tolerance is not None:
                    try:
                        ok = abs(float(_strip_type_prefix(actual).replace(',', '.')) - float(str(expected).replace(',', '.'))) <= float(tolerance)
                    except Exception:
                        ok = False
                else:
                    ok = _norm(actual) == _norm(expected)
                entry["variable"] = variable
                entry["expected"] = expected
                entry["actual"] = actual
                entry["passed"] = bool(ok)
                entry["detail"] = "matched" if ok else "mismatch"
            else:
                raise ValueError("unsupported regression step action: %s" % action)
        except Exception as step_err:
            entry["passed"] = False
            entry["detail"] = str(step_err)
        if entry.get("passed"):
            passed += 1
        else:
            failed += 1
        results.append(entry)
        print("REGRESSION_STEP: %s" % json.dumps(entry))

    summary = {"total": len(steps), "passed": passed, "failed": failed, "steps": results}
    print("###REGRESSION_SUMMARY###")
    print(json.dumps(summary))
    print("###REGRESSION_SUMMARY_END###")
    if failed > 0:
        print("SCRIPT_ERROR: regression failed %d step(s)" % failed)
        sys.exit(1)
    print("SCRIPT_SUCCESS: regression passed %d/%d steps" % (passed, len(steps)))
    sys.exit(0)
except Exception as e:
    detailed_error = traceback.format_exc()
    error_message = "Error in visu_runtime_regression for %s: %s\n%s" % (PROJECT_FILE_PATH, e, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    sys.exit(1)