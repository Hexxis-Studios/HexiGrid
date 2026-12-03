"""Opt-in worker authentication for the installed local codex-lb engine.
Reuses upstream key/account enforcement; never changes ordinary client auth.
No credentials are stored by this adapter. See docs/MODEL-POOL-INTEGRATION.md.
"""
import argparse
import logging
import sys
from pathlib import Path

WORKER_HEADER = 'x-hexigrid-pool-worker'

def install_worker_auth(auth):
    original = auth.validate_proxy_api_key_authorization
    async def validate(authorization, *, request=None):
        values = request.headers.getlist(WORKER_HEADER) if request is not None else []
        if values:
            if values != ['1']:
                raise auth.ProxyAuthError('Invalid worker authentication selector')
            return await auth.validate_required_proxy_api_key_authorization(authorization)
        return await original(authorization, request=request)
    auth.validate_proxy_api_key_authorization = validate

def install_go_plan_compatibility(plan_types):
    # Some Codex LB versions recognize Go for quota windows but omit it from
    # account plan transitions. Without this, a Go upgrade/downgrade is ignored.
    account_plans = getattr(plan_types, 'ACCOUNT_PLAN_TYPES', None)
    rate_plans = getattr(plan_types, 'RATE_LIMIT_PLAN_TYPES', ())
    if isinstance(account_plans, set) and 'go' in rate_plans:
        account_plans.add('go')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--upstream', type=Path, required=True)
    parser.add_argument('--port', type=int, default=2455)
    args = parser.parse_args()
    sys.path.insert(0, str(args.upstream.resolve()))
    import app.core.auth.dependencies as auth
    install_worker_auth(auth)
    try:
        import app.core.clients.proxy as proxy
        try:
            import app.core.clients.proxy_websocket as proxy_websocket
        except ModuleNotFoundError as error:
            if error.name != 'app.core.clients.proxy_websocket':
                raise
            proxy_websocket = None
        from pool_workspaces import install_workspace_routing
        install_workspace_routing(auth, proxy, WORKER_HEADER, websocket_module=proxy_websocket)
    except Exception:
        logging.warning('Codex LB workspace inference routing is unavailable for this version.')
    try:
        from app.core import plan_types
        install_go_plan_compatibility(plan_types)
    except (ImportError, AttributeError):
        logging.warning('Codex LB plan compatibility is unavailable for this version.')
    import uvicorn
    from app.main import app
    try:
        from pool_workspaces import install_workspace_status
        install_workspace_status(app)
    except Exception:
        logging.warning('Codex LB workspace details are unavailable for this version.')
    uvicorn.run(app, host='127.0.0.1', port=args.port, log_level='error', access_log=False)
