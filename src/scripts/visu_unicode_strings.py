import System
import scriptengine as se
from System.Reflection import BindingFlags as B

ACTION = {UNICODE_ACTION}
DEFINE_NAME = 'VISU_USEWSTRING'

# VisualOptionsWatcher 是 IDE 中“可视化管理器 → Unicode 字符串”选项的持有者：
# set_UseUnicodeStrings(bool) 会写入可视化管理器设置并保存到工程数据库。
# 注意：编译器还要检查 Application 的编译器定义 VISU_USEWSTRING；
# 两边必须同时开启或同时关闭，否则编译会报“不一致的 unicode 设置”。
assemblies = System.AppDomain.CurrentDomain.GetAssemblies()
watcher_type = None
for assembly in assemblies:
    try:
        watcher_type = assembly.GetType('_3S.CoDeSys.VisualObject.VisualOptionsWatcher')
    except Exception:
        watcher_type = None
    if watcher_type is not None:
        break
if watcher_type is None:
    raise RuntimeError('未找到 VisualOptionsWatcher：请确认工程已打开且包含可视化对象（VisualObject.plugin 已加载）。')

instance = watcher_type.GetField('s_Instance', B.NonPublic | B.Static).GetValue(None)
if instance is None:
    singleton_getter = [m for m in watcher_type.GetMethods(B.NonPublic | B.Static | B.Instance | B.Public) if m.Name == 'get_Singleton']
    if singleton_getter:
        instance = singleton_getter[0].Invoke(None, None)
if instance is None:
    raise RuntimeError('VisualOptionsWatcher 单例尚未初始化：请打开一次含 Visu 对象的工程后再重试。')

methods = dict((m.Name, m) for m in watcher_type.GetMethods(B.NonPublic | B.Static | B.Instance | B.Public))
getter = methods['get_UseUnicodeStrings']
setter = methods['set_UseUnicodeStrings']


def _get_application(project):
    try:
        app = project.active_application
        if app is not None:
            return app
    except Exception:
        pass
    for obj in project.get_children(True):
        try:
            if getattr(obj, 'is_application', False):
                return obj
        except Exception:
            pass
    return None


def _split_defines(raw):
    # CODESYS Build Properties 的 compiler_defines 是逗号分隔列表；
    # 兼容历史写入的换行/分号分隔值，统一规范化为无空格逗号列表。
    text = (raw or '').replace('\r', ',').replace('\n', ',').replace(';', ',')
    out = []
    for part in text.split(','):
        name = part.strip()
        if name and name not in out:
            out.append(name)
    return out


project = se.projects.primary
app = _get_application(project)
bp = getattr(app, 'build_properties', None) if app is not None else None
define_supported = bool(bp is not None and getattr(bp, 'compiler_defines_is_valid', False))

if ACTION in ('enable', 'disable'):
    target = (ACTION == 'enable')
    setter.Invoke(instance, System.Array[System.Object]([target]))
    if define_supported:
        defines = _split_defines(bp.compiler_defines)
        if target and DEFINE_NAME not in defines:
            defines.append(DEFINE_NAME)
        if not target:
            defines = [d for d in defines if d != DEFINE_NAME]
        bp.compiler_defines = ','.join(defines)
    project.save()
    print('SAVED=1')
else:
    print('SAVED=0')

enabled = bool(getter.Invoke(instance, None))
defines_now = _split_defines(bp.compiler_defines) if define_supported else []
define_on = DEFINE_NAME in defines_now
print('UNICODE_STRINGS=' + ('Enabled' if enabled else 'Disabled'))
print('COMPILER_DEFINE=' + (DEFINE_NAME if define_on else '(absent)'))
print('COMPILER_DEFINES=' + (','.join(defines_now) if define_supported else 'n/a'))
if enabled != define_on:
    print('WARN=可视化选项与编译器定义不一致，请重新运行 enable 或 disable，并重新打开工程后编译。')
print('SCRIPT_SUCCESS: Unicode strings option = ' + ('Enabled' if enabled else 'Disabled'))