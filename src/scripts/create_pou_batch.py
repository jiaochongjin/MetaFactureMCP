import sys, scriptengine as script_engine, os, traceback, json
import re as _re

POUS_JSON = {POUS_JSON}
PARENT_PATH_REL = "{PARENT_PATH}"
SAVE_PROJECT = {SAVE_PROJECT}

pou_type_map = {
    "Program": script_engine.PouType.Program,
    "FunctionBlock": script_engine.PouType.FunctionBlock,
    "Function": script_engine.PouType.Function,
}
LANG_ATTR_MAP = {
    "ST": "st",
    "LD": "ladder",
    "FBD": "fbd",
    "SFC": "sfc",
    "IL": "instruction_list",
    "CFC": "cfc",
}

def _resolve_parent(project, parent_path):
    if parent_path == "Application":
        project_name = os.path.splitext(os.path.basename(PROJECT_FILE_PATH))[0]
        potential_paths = [
            "Application",
            "%s.Application" % project_name,
            "%s/Application" % project_name,
            "PLCWinNT/Plc Logic/Application",
            "PLCWinNT.Plc Logic.Application",
            project_name,
        ]
        for path in potential_paths:
            candidate = find_object_by_path_robust(project, path, "parent container")
            if candidate:
                return candidate
        try:
            if hasattr(project, 'active_application'):
                app = project.active_application
                if app:
                    return app
            if hasattr(project, 'find'):
                apps = project.find("Application", True)
                if apps:
                    return apps[0]
        except Exception:
            pass
        return None
    return find_object_by_path_robust(project, parent_path, "parent container")

try:
    items = json.loads(POUS_JSON)
    if not isinstance(items, list) or not items:
        raise ValueError("pous must be a non-empty array.")
    print("DEBUG: create_pou_batch count=%d parent='%s' project='%s'" % (len(items), PARENT_PATH_REL, PROJECT_FILE_PATH))

    primary_project = ensure_project_open(PROJECT_FILE_PATH)
    if 'apply_application_selection' in globals():
        apply_application_selection(primary_project)

    parent_object = _resolve_parent(primary_project, PARENT_PATH_REL)
    if not parent_object:
        raise ValueError("Parent object not found for path: %s" % PARENT_PATH_REL)
    if not hasattr(parent_object, 'create_pou'):
        raise TypeError("Parent object '%s' does not support create_pou." % PARENT_PATH_REL)

    lang_attrs = getattr(script_engine, "ImplementationLanguages", None)
    created = []
    failed = []

    for idx, item in enumerate(items):
        name = (item.get("name") or "").strip()
        type_str = (item.get("type") or "Program").strip()
        language = (item.get("language") or "ST").strip().upper()
        decl = item.get("declarationCode")
        impl = item.get("implementationCode")
        try:
            if not name:
                raise ValueError("POU name empty.")
            pou_type_enum = pou_type_map.get(type_str)
            if not pou_type_enum:
                raise ValueError("Invalid POU type: %s" % type_str)

            lang_guid = None
            attr_name = LANG_ATTR_MAP.get(language)
            if lang_attrs is not None and attr_name:
                try:
                    lang_guid = getattr(lang_attrs, attr_name, None)
                except Exception:
                    lang_guid = None

            if type_str == 'Function':
                ret_type = 'BOOL'
                try:
                    m = _re.search(r'FUNCTION\s+\w+\s*:\s*([\w.()]+)', decl or '')
                    if m:
                        ret_type = m.group(1)
                except Exception:
                    pass
                new_pou = parent_object.create_pou(name=name, type=pou_type_enum, language=lang_guid, return_type=ret_type)
            else:
                new_pou = parent_object.create_pou(name=name, type=pou_type_enum, language=lang_guid)

            if not new_pou:
                raise RuntimeError("create_pou returned None.")

            if decl is not None:
                decl_obj = getattr(new_pou, 'textual_declaration', None)
                if decl_obj is not None and hasattr(decl_obj, 'replace'):
                    decl_obj.replace(decl)
                else:
                    raise RuntimeError("No writable textual_declaration.")
            if impl is not None:
                impl_obj = getattr(new_pou, 'textual_implementation', None)
                if impl_obj is not None and hasattr(impl_obj, 'replace'):
                    impl_obj.replace(impl)
                else:
                    raise RuntimeError("No writable textual_implementation.")

            created.append(name)
            print("CREATED [%d/%d]: %s (%s, %s)" % (idx + 1, len(items), name, type_str, language))
        except Exception as item_err:
            failed.append("%s: %s" % (name or ("#%d" % (idx + 1)), item_err))
            print("ITEM_ERROR [%d/%d] %s: %s" % (idx + 1, len(items), name or "?", item_err))

    saved = False
    if created and SAVE_PROJECT:
        primary_project.save()
        saved = True
        print("DEBUG: Project saved after creating %d POU(s)." % len(created))

    result = {"total": len(items), "created": created, "failed": failed, "saved": saved}
    print("### CREATE_POU_BATCH_RESULT ###")
    print(json.dumps(result, ensure_ascii=False))
    print("### END_CREATE_POU_BATCH_RESULT ###")
    print("SCRIPT_SUCCESS: created %d, failed %d." % (len(created), len(failed)))
    sys.exit(0)
except Exception as e:
    detailed_error = traceback.format_exc()
    print("Error creating POUs in batch for project '%s': %s\n%s" % (PROJECT_FILE_PATH, e, detailed_error))
    print("SCRIPT_ERROR: Error creating POUs in batch: %s" % e)
    sys.exit(1)
