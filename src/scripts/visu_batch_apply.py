import sys, scriptengine as script_engine, os, traceback, json

DELETE_NAMES = {DELETE_NAMES}
IMPORT_FILES = {IMPORT_FILES}
PARENT_OBJECT_PATH = {PARENT_OBJECT_PATH}
SAVE_PROJECT = {SAVE_PROJECT}

try:
    primary_project = ensure_project_open(PROJECT_FILE_PATH)
    parent_path = PARENT_OBJECT_PATH.strip() or "Application"
    parent_object = find_object_by_path_robust(primary_project, parent_path, "batch parent")
    if parent_object is None:
        raise ValueError("Parent object not found: %s" % parent_path)

    deleted = []
    for name in DELETE_NAMES:
        name = str(name).strip()
        if not name:
            continue
        obj_path = parent_path.rstrip("/") + "/" + name
        obj = find_object_by_path_robust(primary_project, obj_path, "delete target")
        if obj is None:
            print("SKIP_DELETE: %s (not found)" % obj_path)
            continue
        if hasattr(obj, 'remove'):
            obj.remove()
        elif hasattr(obj, 'delete'):
            obj.delete()
        else:
            raise TypeError("Object has no remove/delete: %s" % obj_path)
        deleted.append(name)
        print("DELETED: %s" % name)

    imported = []
    for import_path in IMPORT_FILES:
        import_path = str(import_path)
        if not import_path or not os.path.isfile(import_path):
            raise ValueError("Import file does not exist: %s" % import_path)
        result = parent_object.import_native(import_path)
        count = 0
        try:
            imported_objects = list(getattr(result, 'imported_objects', None) or [])
            count = len(imported_objects)
        except Exception:
            count = 0
        imported.append(os.path.basename(import_path))
        print("IMPORTED: %s (objects=%d)" % (os.path.basename(import_path), count))

    if SAVE_PROJECT:
        primary_project.save()
        print("SAVED: project saved once after batch apply")

    summary = {"deleted": deleted, "imported": imported, "saved": bool(SAVE_PROJECT)}
    print("###BATCH_RESULT###")
    print(json.dumps(summary))
    print("###BATCH_RESULT_END###")
    print("SCRIPT_SUCCESS: batch apply completed")
    sys.exit(0)
except Exception as e:
    detailed_error = traceback.format_exc()
    error_message = "Error in visu_batch_apply for %s: %s\n%s" % (PROJECT_FILE_PATH, e, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    sys.exit(1)