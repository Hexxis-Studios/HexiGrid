import asyncio
import importlib.util
import pathlib
import unittest
import json
from contextlib import ExitStack, asynccontextmanager
from types import SimpleNamespace
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('worker_auth', pathlib.Path(__file__).parents[1]/'scripts/pool-worker-auth.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
workspace_spec=importlib.util.spec_from_file_location('pool_workspaces', pathlib.Path(__file__).parents[1]/'scripts/pool_workspaces.py')
workspaces=importlib.util.module_from_spec(workspace_spec);workspace_spec.loader.exec_module(workspaces)
class Headers:
 def __init__(self, values): self.values=values
 def getlist(self, name): return self.values if name==m.WORKER_HEADER else []
class TestAuth(unittest.IsolatedAsyncioTestCase):
 def test_workspace_numbers_do_not_invent_zero_for_missing_values(self):
  for value in (None, False, True, '', '  ', 'invalid'):
   self.assertIsNone(workspaces._number(value))
  self.assertEqual(workspaces._number(0), 0)
  self.assertEqual(workspaces._number('12.5'), 12.5)

 def test_expired_allowance_is_not_presented_as_current(self):
  window=SimpleNamespace(used_percent=86, limit_window_seconds=604800, reset_at=999, reset_after_seconds=None)
  with patch.object(workspaces.time, 'time', return_value=1000):
   expired=workspaces._window(window)
   self.assertIsNone(expired['remaining'])
   self.assertIsNone(expired['resetAt'])
   self.assertEqual(expired['minutes'], 10080)
   window.reset_at=1001
   self.assertEqual(workspaces._window(window)['remaining'],14)

 async def test_opt_in_enforces_key_without_changing_ordinary_clients(self):
  calls=[]
  async def ordinary(value, *, request=None): calls.append('ordinary');return None
  async def required(value):
   calls.append('required')
   if value!='Bearer synthetic': raise ValueError('missing key')
   return {'assigned_accounts':['synthetic-account']}
  auth=SimpleNamespace(validate_proxy_api_key_authorization=ordinary,validate_required_proxy_api_key_authorization=required,ProxyAuthError=ValueError)
  m.install_worker_auth(auth)
  invoke=auth.validate_proxy_api_key_authorization
  self.assertIsNone(await invoke(None,request=SimpleNamespace(headers=Headers([]))))
  with self.assertRaises(ValueError): await invoke(None,request=SimpleNamespace(headers=Headers(['1'])))
  self.assertEqual(await invoke('Bearer synthetic',request=SimpleNamespace(headers=Headers(['1']))),{'assigned_accounts':['synthetic-account']})
  for values in [['0'],['1','1']]:
   with self.assertRaises(ValueError): await invoke('Bearer synthetic',request=SimpleNamespace(headers=Headers(values)))
  self.assertEqual(calls,['ordinary','required','required'])
 def test_go_can_transition_between_subscription_plans(self):
  plans=SimpleNamespace(ACCOUNT_PLAN_TYPES={'free','plus','pro','team'},RATE_LIMIT_PLAN_TYPES={'free','plus','pro','team','go'})
  m.install_go_plan_compatibility(plans)
  self.assertIn('go',plans.ACCOUNT_PLAN_TYPES)

 async def test_upstream_accepts_go_upgrade_and_confirmed_downgrade(self):
  from app.core import plan_types
  from app.core.usage.models import UsagePayload
  from app.modules.usage import updater
  already_supported='go' in plan_types.ACCOUNT_PLAN_TYPES
  try:
   m.install_go_plan_compatibility(plan_types)
   account=SimpleNamespace(id='qa-account',workspace_id=None,plan_type='go')
   async def clear(_account_id): pass
   async def confirm(*_args,**_kwargs): return True
   with patch.object(updater,'_clear_workspace_less_free_plan_observations',clear), \
        patch.object(updater,'_free_plan_downgrade_is_confirmed',confirm):
    self.assertFalse(await updater._payload_mismatches_account_slot(account,UsagePayload(plan_type='plus')))
    self.assertFalse(await updater._payload_mismatches_account_slot(account,UsagePayload(plan_type='free')))
  finally:
   if not already_supported: plan_types.ACCOUNT_PLAN_TYPES.discard('go')

class TestWorkspaces(unittest.IsolatedAsyncioTestCase):
 def test_workspace_references_are_stable_and_scoped_to_the_pool_account(self):
  first=workspaces.workspace_reference('pool-1','workspace-1')
  self.assertEqual(first,workspaces.workspace_reference('pool-1','workspace-1'))
  self.assertNotEqual(first,workspaces.workspace_reference('pool-2','workspace-1'))
  self.assertNotEqual(first,workspaces.workspace_reference('pool-1','workspace-2'))
  self.assertRegex(first,r'^[a-f0-9]{64}$')

 def test_workspace_reference_resolves_only_current_available_membership(self):
  payload={'accounts':[{'id':'personal','name':'Personal'},{'id':'team','name':'Business'}]}
  memberships=workspaces.project_memberships(payload,'personal','pool-1')
  reference=workspaces.workspace_reference('pool-1','team')
  self.assertEqual(workspaces.resolve_workspace_reference(memberships,reference),'team')
  with self.assertRaises(ValueError): workspaces.resolve_workspace_reference(memberships,workspaces.workspace_reference('pool-2','team'))
  with self.assertRaises(ValueError): workspaces.resolve_workspace_reference(memberships+[memberships[1]],reference)
  memberships[1]['available']=False
  with self.assertRaises(ValueError): workspaces.resolve_workspace_reference(memberships,reference)
  with self.assertRaises(ValueError): workspaces.resolve_workspace_reference(memberships,'bad')

 async def test_distinct_workspace_allowances_are_fetched_and_credentials_stay_inside_pool(self):
  from fastapi import FastAPI
  from fastapi.responses import JSONResponse
  import httpx
  from app.db.models import AccountStatus
  from app.core.auth.dashboard_access import Permission
  from app.core.usage.models import UsagePayload

  account=SimpleNamespace(id='pool-1',chatgpt_account_id='personal-id',access_token_encrypted=b'encrypted',status=AccountStatus.ACTIVE,delete_requested_at=None)
  payload={'accounts':[{'id':'personal-id','name':'Personal','plan_type':'plus','structure':'personal'},
                       {'id':'basic-id','name':'Business Basic','plan_type':'business_basic','structure':'business'},
                       {'id':'premium-id','name':'Business Premium','plan_type':'business_premium','structure':'business'}]}
  calls=[]
  fail_business=[False]
  active=[0,0]
  class Content:
   async def read(self, limit):
    await asyncio.sleep(.01)
    return json.dumps(payload).encode()
  class Response:
   status=200
   content_length=None
   content=Content()
   async def __aenter__(self): return self
   async def __aexit__(self,*args): pass
  class Session:
   def get(self,url,**kwargs):
    calls.append(('check',url,kwargs.get('allow_redirects')))
    return Response()
  @asynccontextmanager
  async def db_session(): yield object()
  @asynccontextmanager
  async def http_session(): yield Session()
  class Repo:
   def __init__(self,session): pass
   async def get_by_id(self,account_id): return account if account_id=='pool-1' else None
  class Encryptor:
   def decrypt(self,value): return 'private-token'
  async def resolve(account,*,operation): return None
  async def fetch_usage(*,access_token,account_id,**kwargs):
   calls.append(('usage',account_id))
   active[0]+=1
   active[1]=max(active)
   await asyncio.sleep(.01)
   active[0]-=1
   if account_id=='basic-id' and fail_business[0]: raise RuntimeError('provider unavailable')
   used={'personal-id':86,'basic-id':0,'premium-id':27}.get(account_id, 0)
   return UsagePayload.model_validate({'plan_type':'plus',
    'rate_limit':{'secondary_window':{'used_percent':used,'limit_window_seconds':604800}},'credits':{'has_credits':False}})
  settings=SimpleNamespace(upstream_base_url='https://chatgpt.com/backend-api')
  with patch('app.db.session.get_background_session',db_session), patch('app.db.session.detach_session_objects',lambda session:None), \
       patch('app.modules.accounts.repository.AccountsRepository',Repo), patch('app.core.crypto.TokenEncryptor',Encryptor), \
       patch('app.modules.usage.updater._resolve_upstream_route_for_account',resolve), patch('app.core.clients.http.lease_http_session',http_session), \
       patch('app.core.clients.usage.fetch_usage',fetch_usage), patch('app.core.config.settings.get_settings',lambda:settings):
   app=FastAPI()
   @app.get('/{path:path}')
   async def fallback(path): return JSONResponse({'error':'not found'},status_code=404)
   workspaces.install_workspace_status(app)
   route=next(route for route in app.routes if getattr(route,'path','')=='/api/hexigrid/accounts/{account_id}/workspaces')
   self.assertEqual(route.dependant.dependencies[0].call.requirement.permission,Permission.ACCOUNTS_WRITE)
   app.dependency_overrides[route.dependant.dependencies[0].call]=lambda:None
   async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
    response=await client.get('/api/hexigrid/accounts/pool-1/workspaces')
    self.assertEqual(response.status_code,200,'workspace route must precede Codex LB’s catch-all')
    self.assertEqual(response.json()['status'],'checked')
   calls.clear()
   first,second=await asyncio.gather(route.endpoint('pool-1'),route.endpoint('pool-1'))
   self.assertEqual(first,second)
   self.assertEqual([item['usage']['secondary']['remaining'] for item in first['workspaces']],[14,100,73])
   self.assertEqual([item['selected'] for item in first['workspaces']],[True,False,False])
   self.assertEqual(first['workspaces'][1]['reference'],workspaces.workspace_reference('pool-1','basic-id'))
   self.assertEqual(sum(item[0]=='check' for item in calls),1)
   self.assertEqual(sum(item[0]=='usage' for item in calls),3)
   self.assertEqual(active[1],3,'workspace allowances should be fetched concurrently')
   self.assertNotIn('private-token',json.dumps(first))
   self.assertNotIn('basic-id',json.dumps(first))
   self.assertNotIn('premium-id',json.dumps(first))
   self.assertTrue(all(item[2] is False for item in calls if item[0]=='check'))
   await asyncio.sleep(0)
   fail_business[0]=True
   retried=await route.endpoint('pool-1')
   self.assertEqual(sum(item[0]=='check' for item in calls),2)
   self.assertIsNone(retried['workspaces'][1]['usage'])
   self.assertEqual(retried['workspaces'][2]['usage']['secondary']['remaining'], 73)

   payload['accounts'][1]['plan_type'] = 'business_premium'
   payload['accounts'][2]['plan_type'] = 'business_basic'
   account.status = AccountStatus.REAUTH_REQUIRED
   self.assertEqual(await route.endpoint('pool-1'), {'status': 'sign_in_needed', 'workspaces': [], 'routingSupported': False})
   self.assertNotIn(first['workspaces'][1]['reference'], workspaces._WORKSPACE_REFERENCES)
   account.status = AccountStatus.ACTIVE
   fail_business[0]=False
   recovered = await route.endpoint('pool-1')
   self.assertEqual([item['plan'] for item in recovered['workspaces']], ['plus', 'business_premium', 'business_basic'])
   self.assertEqual([item['reference'] for item in recovered['workspaces']], [item['reference'] for item in first['workspaces']])
   self.assertEqual([item['usage']['secondary']['remaining'] for item in recovered['workspaces']], [14,100,73])

   payload['accounts'].extend({'id':f'extra-{i}','name':f'Extra {i}'} for i in range(6))
   active[1]=0
   await route.endpoint('pool-1')
   self.assertEqual(active[1],4,'workspace refreshes must respect the shared concurrency limit')

 def test_workspace_discovery_rejects_untrusted_destinations(self):
  self.assertEqual(workspaces.accounts_check_url('https://chatgpt.com/backend-api'),'https://chatgpt.com/backend-api/wham/accounts/check')
  for value in ['http://chatgpt.com/backend-api','https://chatgpt.com@evil.test','https://evil.test/backend-api']:
   with self.assertRaises(ValueError): workspaces.accounts_check_url(value)

 async def test_workspace_route_is_bound_to_one_scoped_pool_account(self):
  reference='a'*64
  prior=workspaces.WORKSPACE_ROUTING_INSTALLED
  old_refs=dict(workspaces._WORKSPACE_REFERENCES)
  old_by_account=dict(workspaces._WORKSPACE_REFERENCES_BY_ACCOUNT)
  workspaces._WORKSPACE_REFERENCES.clear(); workspaces._WORKSPACE_REFERENCES_BY_ACCOUNT.clear()
  workspaces.register_workspace_references('pool-1',[{'reference':reference,'_id':'business-id','available':True}])
  key=SimpleNamespace(account_assignment_scope_enabled=True,assigned_account_ids=['pool-1'])
  async def validate(value,*,request=None): return key
  auth=SimpleNamespace(validate_proxy_api_key_authorization=validate,ProxyAuthError=ValueError)
  builder=lambda inbound,token,account_id:{'account':account_id}
  proxy=SimpleNamespace(_build_upstream_headers=builder,_build_upstream_websocket_headers=builder)
  workspaces.install_workspace_routing(auth,proxy)
  request=SimpleNamespace(scope={'state':{'hexigrid_workspace_ref':reference}},headers=Headers(['1']))
  context_token=workspaces._WORKSPACE_ROUTE_CONTEXT.set(None)
  try:
   await auth.validate_proxy_api_key_authorization('Bearer scoped',request=request)
   self.assertEqual(proxy._build_upstream_headers({},'token','personal-id')['account'],'business-id')
   key.assigned_account_ids=['pool-2']
   workspaces._WORKSPACE_ROUTE_CONTEXT.set(None)
   with self.assertRaises(ValueError): await auth.validate_proxy_api_key_authorization('Bearer scoped',request=request)
   key.assigned_account_ids=['pool-1']
   request.headers=Headers([])
   with self.assertRaises(ValueError): await auth.validate_proxy_api_key_authorization('Bearer scoped',request=request)
  finally:
   workspaces._WORKSPACE_ROUTE_CONTEXT.reset(context_token)
   workspaces._WORKSPACE_REFERENCES.clear(); workspaces._WORKSPACE_REFERENCES.update(old_refs)
   workspaces._WORKSPACE_REFERENCES_BY_ACCOUNT.clear(); workspaces._WORKSPACE_REFERENCES_BY_ACCOUNT.update(old_by_account)
   workspaces.WORKSPACE_ROUTING_INSTALLED=prior

 async def test_overlapping_http_and_websocket_turns_keep_the_verified_workspace(self):
  from app.core.clients import proxy, proxy_websocket

  workspace_ids = ('personal-id', 'business-basic-id', 'business-premium-id')
  refs = {workspace: workspaces.workspace_reference('pool-route-fixture', workspace) for workspace in workspace_ids}
  scoped_key = SimpleNamespace(account_assignment_scope_enabled=True, assigned_account_ids=['pool-route-fixture'])
  async def validate(_authorization, *, request=None): return scoped_key
  auth = SimpleNamespace(validate_proxy_api_key_authorization=validate, ProxyAuthError=ValueError)
  builders = (
   (proxy, '_build_upstream_headers'),
   (proxy, '_build_upstream_websocket_headers'),
   (proxy_websocket, '_build_upstream_websocket_headers'),
  )
  ready = asyncio.Event()
  active = 0
  async def egress(scope, _receive, _send):
   nonlocal active
   request = SimpleNamespace(scope=scope, headers=Headers(['1']))
   await auth.validate_proxy_api_key_authorization('Bearer disposable', request=request)
   active += 1
   if active == len(workspace_ids) * len(builders):
    ready.set()
   await ready.wait()
   module, name = builders[scope['builder']]
   headers = getattr(module, name)({}, 'disposable', 'default-id')
   return next(value for name, value in headers.items() if name.lower() == 'chatgpt-account-id')

  with ExitStack() as cleanup:
   cleanup.enter_context(patch.object(workspaces, '_WORKSPACE_REFERENCES', {}))
   cleanup.enter_context(patch.object(workspaces, '_WORKSPACE_REFERENCES_BY_ACCOUNT', {}))
   cleanup.enter_context(patch.object(workspaces, 'WORKSPACE_ROUTING_INSTALLED', False))
   for module, name in builders:
    cleanup.enter_context(patch.object(module, name, getattr(module, name)))
   workspaces.register_workspace_references('pool-route-fixture', [
    {'reference': reference, '_id': workspace, 'available': True} for workspace, reference in refs.items()
   ])
   workspaces.install_workspace_routing(auth, proxy, websocket_module=proxy_websocket)
   app = workspaces.WorkspacePathMiddleware(egress)
   scopes = [
    {'type': 'websocket' if index == 2 else 'http', 'builder': index,
     'path': f'/_hexigrid/workspaces/{reference}/backend-api/codex/responses'}
    for reference in refs.values() for index in range(len(builders))
   ]
   header_values = await asyncio.wait_for(asyncio.gather(*(app(scope, None, None) for scope in scopes)), timeout=2)
   self.assertEqual(header_values, [workspace for workspace in workspace_ids for _ in builders])
   self.assertEqual(await app({'type': 'http', 'builder': 0, 'path': '/backend-api/codex/responses'}, None, None), 'default-id')

   async def skipped_auth(_scope, _receive, _send):
    proxy_websocket._build_upstream_websocket_headers({}, 'disposable', 'default-id')
   with self.assertRaisesRegex(ValueError, 'not verified'):
    await workspaces.WorkspacePathMiddleware(skipped_auth)(scopes[2], None, None)

 async def test_workspace_path_rewrites_only_codex_responses_prefix(self):
  reference='b'*64
  received=[]
  async def app(scope,receive,send):
   received.append((scope['path'],scope['state']['hexigrid_workspace_ref']))
   await send({'type':'http.response.start','status':204,'headers':[]})
   await send({'type':'http.response.body','body':b''})
  prior=workspaces.WORKSPACE_ROUTING_INSTALLED
  workspaces.WORKSPACE_ROUTING_INSTALLED=True
  middleware=workspaces.WorkspacePathMiddleware(app)
  messages=[]
  async def receive(): return {'type':'http.request','body':b'','more_body':False}
  async def send(message): messages.append(message)
  try:
   await middleware({'type':'http','path':f'/_hexigrid/workspaces/{reference}/backend-api/codex/responses','raw_path':b'','state':{}},receive,send)
   self.assertEqual(received,[('/backend-api/codex/responses',reference)])
   self.assertEqual(messages[0]['status'],204)
   messages.clear();received.clear()
   await middleware({'type':'http','path':f'/_hexigrid/workspaces/{reference}/api/accounts','raw_path':b'','state':{}},receive,send)
   self.assertEqual(received,[])
   self.assertEqual(messages[0]['status'],404)
  finally:
   workspaces.WORKSPACE_ROUTING_INSTALLED=prior
if __name__=='__main__':unittest.main()
