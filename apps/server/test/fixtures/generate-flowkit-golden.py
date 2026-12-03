# Regenerates flowkit-golden.json from Flow Kit's own prompt code.
# Flow Kit is read as text and executed in isolation: nothing is imported from
# the Flow Kit package and nothing is written to its tree.
#
#   PYTHONDONTWRITEBYTECODE=1 python3 -I -B generate-flowkit-golden.py \
#     "$(cat flowkit-golden-cases.json)" > flowkit-golden.json
#
# Set FLOWKIT_AGENT to point at another checkout's agent/ directory.
import ast, json, sys, types
import os
FK = os.environ.get('FLOWKIT_AGENT', os.path.expanduser('~/Desktop/flowkit/agent'))
mat_src = open(f'{FK}/materials.py').read()
mat_mod = types.ModuleType('agent.materials')
exec(compile('from __future__ import annotations\n' + mat_src, 'materials.py', 'exec'), mat_mod.__dict__)
sys.modules['agent'] = types.ModuleType('agent')
sys.modules['agent.materials'] = mat_mod

proj_src = open(f'{FK}/api/projects.py').read()
tree = ast.parse(proj_src)
keep = [n for n in tree.body if (isinstance(n, ast.Assign) and any(getattr(t, 'id', '') == 'COMPOSITION_GUIDELINES' for t in n.targets))
        or (isinstance(n, ast.FunctionDef) and n.name == '_build_character_profile')]
ns = {}
exec(compile(ast.Module(body=[ast.parse('from __future__ import annotations').body[0]] + keep, type_ignores=[]), 'projects.py', 'exec'), ns)
build = ns['_build_character_profile']

cases = json.loads(sys.argv[1])
out = {
  'materials': {k: {f: v.get(f) for f in ('name','style_instruction','negative_prompt','scene_prefix','lighting')} for k, v in mat_mod.MATERIALS.items()},
  'profiles': [dict(input=case, flowkit=build(case['name'], case['description'], case['story'], entity_type=case['entity_type'], material_id=case['material'])) for case in cases],
}
print(json.dumps(out, indent=2, ensure_ascii=False))
