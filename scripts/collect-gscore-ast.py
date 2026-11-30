"""Bounded, read-only Python AST adapter; never imports or executes scanned modules."""
import ast
import hashlib
import json
import os
from pathlib import Path
import sys
import warnings
warnings.filterwarnings("ignore", category=SyntaxWarning)
try:
 import resource
 resource.setrlimit(resource.RLIMIT_CPU,(15,15))
 resource.setrlimit(resource.RLIMIT_AS,(512*1024*1024,512*1024*1024))
except (ImportError,ValueError,OSError):pass

root=Path(sys.argv[1]).resolve()
base=root/'gsuid_core' if (root/'gsuid_core').is_dir() else root
kinds={'command','fullmatch','prefix','suffix','keyword','regex'}
rows=[]
files=0

def bounded_files(directory):
 global files
 if directory.is_symlink() or not directory.is_dir():return
 for current,dirs,names in os.walk(directory,followlinks=False):
  path=Path(current)
  dirs[:]=sorted(d for d in dirs if not d.startswith('.') and d not in {'data','resources','venv','node_modules','__pycache__'} and not (path/d).is_symlink() and len(path.relative_to(directory).parts)<20)
  for name in sorted(names):
   if not name.endswith('.py'):continue
   files+=1
   if files>10000:raise ValueError('too many files')
   yield path/name

# Only the audited helper AST is supported; an upstream change disables this shortcut.
helper_cache={}
def verified_helpers(path):
 plugin=base/'plugins'/'XutheringWavesUID'/'XutheringWavesUID'
 if not path.is_relative_to(plugin):return False
 target=plugin/'utils'/'util.py'
 if target not in helper_cache:
  try:
   if not target.resolve().is_relative_to(plugin.resolve()) or target.stat().st_size>1000000:return False
   tree=ast.parse(target.read_text())
   nodes=[n for n in tree.body if (isinstance(n,ast.FunctionDef) and n.name in ('refresh_aliases','with_refresh_alias')) or (isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='REFRESH_WORDS' for t in n.targets))]
   helper_cache[target]=hashlib.sha256(ast.dump(ast.Module(body=nodes,type_ignores=[]),include_attributes=False).encode()).hexdigest()=='29640d1130bb33189b8607bb132f3e108d66b0b0956fdd059edb8b2369fb8d47'
  except (OSError,SyntaxError,UnicodeError):helper_cache[target]=False
 return helper_cache[target]

def val(n,e):
 if isinstance(n,ast.Name):return e[n.id]
 if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id in e.get('__verified_helpers__',set()):
  if not 1<=len(n.args)<=2 or any(k.arg!='suffix' for k in n.keywords):raise ValueError('unsupported')
  words=val(n.args[0],e); suffix=val(n.args[1],e) if len(n.args)==2 else next((val(k.value,e) for k in n.keywords if k.arg=='suffix'),True)
  if not isinstance(words,list) or not all(isinstance(w,str) for w in words) or not isinstance(suffix,bool):raise ValueError('unsupported')
  bases=[w for w in words if not w.startswith('查询')]; aliases=[a+w for w in bases for a in ('刷新','更新')]
  if suffix:aliases += [w+a for w in bases for a in ('刷新','更新')]
  return words+aliases if n.func.id=='with_refresh_alias' else aliases
 if isinstance(n,(ast.Tuple,ast.List)):
  out=[]
  for x in n.elts:
   if isinstance(x,ast.Starred):
    v=val(x.value,e)
    if not isinstance(v,(list,tuple,dict)):raise ValueError('unsupported expansion')
    out.extend(v)
   else:out.append(val(x,e))
  return out
 if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr=='join' and len(n.args)==1 and not n.keywords:
  sep=val(n.func.value,e); parts=val(n.args[0],e)
  if not isinstance(sep,str) or not isinstance(parts,(list,tuple,dict)) or not all(isinstance(x,str) for x in parts):raise ValueError('unsupported join')
  return sep.join(parts)
 if isinstance(n,ast.BinOp) and isinstance(n.op,ast.Add):return val(n.left,e)+val(n.right,e)
 if isinstance(n,ast.JoinedStr):return ''.join(val(x,e) for x in n.values)
 if isinstance(n,ast.FormattedValue) and n.conversion==-1 and n.format_spec is None:return str(val(n.value,e))
 return ast.literal_eval(n)
def safe(n,e,default=None):
 try:return val(n,e)
 except Exception:return default
def arg(d,name,index):return next((x.value for x in d.keywords if x.arg==name),d.args[index] if len(d.args)>index else None)
for folder in ('plugins','buildin_plugins'):
 for p in bounded_files(base/folder):
  rel=p.relative_to(base)
  if any(x.startswith('.') or x in {'data','resources','venv','node_modules','__pycache__'} for x in rel.parts) or p.is_symlink() or p.stat().st_size>1000000:continue
  try: tree=ast.parse(p.read_text())
  except (OSError,SyntaxError,UnicodeError):continue
  env={};sv={}
  # Only read literal assignments in relative imports within this plugin. Never import modules.
  for imp in tree.body:
   if not isinstance(imp,ast.ImportFrom) or not imp.level or not imp.module:continue
   names=[a for a in imp.names if a.name in ('PATTERN','CW_PATTERN','WS_PATTERN','COND_PATTERN','COMMAND_NAME_PATTERN')]
   if not names:continue
   mod=p.parent
   for _ in range(imp.level-1):mod=mod.parent
   mod=mod.joinpath(*imp.module.split('.')); target=mod.with_suffix('.py') if mod.with_suffix('.py').is_file() else mod/'__init__.py'
   try:
    if not target.resolve().is_relative_to((base/rel.parts[0]/rel.parts[1]).resolve()) or target.stat().st_size>1000000:continue
    imported=ast.parse(target.read_text()); literals={}
    for node in imported.body:
     if isinstance(node,ast.Assign) and len(node.targets)==1 and isinstance(node.targets[0],ast.Name):literals[node.targets[0].id]=safe(node.value,literals)
     elif isinstance(node,ast.AnnAssign) and isinstance(node.target,ast.Name):literals[node.target.id]=safe(node.value,literals)
    for a in names:
     if isinstance(literals.get(a.name),str):env[a.asname or a.name]=literals[a.name]
   except (OSError,SyntaxError,UnicodeError):continue
  if rel.parts[1]=='XutheringWavesUID' and verified_helpers(p):
   env['__verified_helpers__']={a.name for n in tree.body if isinstance(n,ast.ImportFrom) and n.module=='utils.util' for a in n.names if a.name in ('with_refresh_alias','refresh_aliases') and a.asname is None}
  for n in tree.body:
   if isinstance(n,(ast.Assign,ast.AnnAssign)):
    targets=n.targets if isinstance(n,ast.Assign) else [n.target]
    if len(targets)!=1 or not isinstance(targets[0],ast.Name):continue
    name=targets[0].id;v=n.value;env[name]=safe(v,env)
    if isinstance(v,ast.Call) and isinstance(v.func,ast.Name) and v.func.id=='SV':sv[name]=safe(arg(v,'name',0),env)
   if not isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)):continue
   for d in n.decorator_list:
    if not isinstance(d,ast.Call) or not isinstance(d.func,ast.Attribute) or not isinstance(d.func.value,ast.Name):continue
    t=d.func.attr.removeprefix('on_');s=sv.get(d.func.value.id)
    if t not in kinds or not s:continue
    values=safe(arg(d,'keyword',0) or arg(d,'keywords',0),env); values=[values] if isinstance(values,str) else values
    if not isinstance(values,(tuple,list)):continue
    pref=arg(d,'prefix',3); pref=True if pref is None else safe(pref,env)
    desc=safe(arg(d,'to_ai',4),env,'') or ast.get_docstring(n) or ''
    for v in values:
     if isinstance(v,str) and v and len(v)<=60000:
      rows.append({'plugin':rel.parts[1],'service':s,'kind':t,'keyword':v,'file':str(rel),'method':n.name,'prefix':pref,'description':desc[:12000] if isinstance(desc,str) else '', 'to_ai':bool(safe(arg(d,'to_ai',4),env,''))})
      if len(rows)>10000:raise ValueError('too many rules')

print(json.dumps(rows,ensure_ascii=False))
