"""Read provider workspace memberships inside the existing Codex LB process.

Only plan and allowance metadata leave this module. Tokens remain in the pool.
"""
import asyncio
import contextvars
import hashlib
import math
import re
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit


_WORKSPACE_REFERENCE = re.compile(r'^[a-f0-9]{64}$')
_WORKSPACE_ROUTE_PREFIX = '/_hexigrid/workspaces/'
_WORKSPACE_ROUTE_CONTEXT = contextvars.ContextVar('hexigrid_codex_workspace_route', default=None)
_UNVERIFIED_WORKSPACE = object()
_WORKSPACE_REFERENCES = {}
_WORKSPACE_REFERENCES_BY_ACCOUNT = {}
WORKSPACE_ROUTING_INSTALLED = False


def _text(value, length=120):
    return ''.join(char for char in value if char.isprintable())[:length] if isinstance(value, str) else ''


def _number(value):
    if isinstance(value, bool) or value is None or (isinstance(value, str) and not value.strip()):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) and result >= 0 else None


def _window(window):
    if window is None:
        return None
    used = _number(window.used_percent)
    seconds = _number(window.limit_window_seconds)
    reset = _number(window.reset_at)
    if reset is None and _number(window.reset_after_seconds) is not None:
        reset = time.time() + _number(window.reset_after_seconds)
    # A past reset belongs to the previous allowance period. Until the
    # provider supplies a fresh window, its remaining percentage is unknown.
    if reset is not None and reset <= time.time():
        used, reset = None, None
    return {
        'remaining': max(0, 100 - min(100, used)) if used is not None else None,
        'minutes': int(seconds / 60) if seconds and seconds % 60 == 0 else None,
        'resetAt': datetime.fromtimestamp(reset, timezone.utc).isoformat() if reset and reset < 253402300800 else None,
    }


def project_usage(payload):
    limits = payload.rate_limit
    credits = payload.credits
    additional = []
    for quota in payload.additional_rate_limits or []:
        rate = quota.rate_limit
        if not rate:
            continue
        primary = _window(rate.primary_window)
        secondary = _window(rate.secondary_window)
        # Old feature counters are history, not a fresh allowance.
        def current(window):
            if not window or not window['resetAt']:
                return None
            return window if datetime.fromisoformat(window['resetAt']).timestamp() > time.time() else None
        primary, secondary = current(primary), current(secondary)
        if primary or secondary:
            additional.append({'label': _text(quota.limit_name or quota.metered_feature), 'primary': primary, 'secondary': secondary})
    return {
        'plan': _text(payload.plan_type, 80),
        'primary': _window(limits.primary_window) if limits else None,
        'secondary': _window(limits.secondary_window) if limits else None,
        'additional': additional,
        'credits': {
            'available': credits.has_credits if credits else None,
            'unlimited': credits.unlimited if credits else None,
            'balance': _number(credits.balance) if credits else None,
        },
    }


def workspace_reference(account_id, workspace_id):
    return hashlib.sha256(('hexigrid-workspace-v1\0' + account_id + '\0' + workspace_id).encode()).hexdigest()


def resolve_workspace_reference(memberships, reference):
    """Resolve only a currently available membership for this account's discovery result."""
    if not isinstance(reference, str) or len(reference) != 64 or any(char not in '0123456789abcdef' for char in reference):
        raise ValueError('Invalid workspace selection')
    matches = [item for item in memberships if item.get('reference') == reference and item.get('available') is True]
    if len(matches) != 1 or not isinstance(matches[0].get('_id'), str) or not matches[0]['_id']:
        raise ValueError('Workspace selection is unavailable')
    return matches[0]['_id']


def register_workspace_references(account_id, memberships):
    """Keep raw provider workspace IDs inside the pool process only."""
    for old_reference in _WORKSPACE_REFERENCES_BY_ACCOUNT.pop(account_id, set()):
        _WORKSPACE_REFERENCES.pop(old_reference, None)
    references = set()
    for item in memberships:
        reference = item.get('reference')
        workspace_id = item.get('_id')
        if not _WORKSPACE_REFERENCE.fullmatch(reference or '') or not isinstance(workspace_id, str) or not workspace_id:
            continue
        if item.get('available') is not True:
            continue
        _WORKSPACE_REFERENCES[reference] = {'account_id': account_id, 'workspace_id': workspace_id}
        references.add(reference)
    _WORKSPACE_REFERENCES_BY_ACCOUNT[account_id] = references


def install_workspace_routing(auth, proxy_module, worker_header='x-hexigrid-pool-worker', *, websocket_module=None):
    """Apply a verified workspace reference to this request's upstream account header."""
    global WORKSPACE_ROUTING_INSTALLED
    http_builder = '_build_upstream_headers'
    websocket_builder = '_build_upstream_websocket_headers'
    if (not callable(getattr(proxy_module, http_builder, None))
            or not callable(getattr(websocket_module or proxy_module, websocket_builder, None))):
        raise RuntimeError('Codex LB does not expose the supported workspace routing hooks.')
    original_validate = auth.validate_proxy_api_key_authorization

    async def validate(authorization, *, request=None):
        state = request.scope.get('state', {}) if request is not None else {}
        reference = state.get('hexigrid_workspace_ref') if isinstance(state, dict) else None
        worker_values = request.headers.getlist(worker_header) if request is not None else []
        if reference and worker_values != ['1']:
            raise auth.ProxyAuthError('Workspace routing is available only to a scoped HexiGrid worker key.')
        result = await original_validate(authorization, request=request)
        if not reference:
            return result
        mapping = _WORKSPACE_REFERENCES.get(reference)
        assigned = list(getattr(result, 'assigned_account_ids', []) or []) if result is not None else []
        scoped = getattr(result, 'account_assignment_scope_enabled', False) if result is not None else False
        if (mapping is None or scoped is not True or len(assigned) != 1
                or assigned[0] != mapping['account_id']):
            raise auth.ProxyAuthError('Workspace routing does not match this worker key account.')
        _WORKSPACE_ROUTE_CONTEXT.set(mapping['workspace_id'])
        return result

    auth.validate_proxy_api_key_authorization = validate

    def route_workspace(original):
        def routed(inbound, access_token, account_id=None, *args, **kwargs):
            selected = _WORKSPACE_ROUTE_CONTEXT.get()
            if selected is _UNVERIFIED_WORKSPACE:
                raise auth.ProxyAuthError('The selected workspace was not verified for this request.')
            return original(inbound, access_token, selected or account_id, *args, **kwargs)
        return routed

    # Native responses WebSockets use proxy_websocket. HTTP responses can
    # also negotiate a WebSocket upstream through the builder in proxy.
    for module, name in (
        (proxy_module, http_builder),
        (proxy_module, websocket_builder),
        (proxy_module, '_build_upstream_transcribe_headers'),
        (websocket_module, websocket_builder),
    ):
        builder = getattr(module, name, None)
        if callable(builder):
            setattr(module, name, route_workspace(builder))
    WORKSPACE_ROUTING_INSTALLED = True


class WorkspacePathMiddleware:
    """Route only the Codex responses API through an opaque, account-bound workspace ref."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get('type') not in ('http', 'websocket'):
            return await self.app(scope, receive, send)
        token = _WORKSPACE_ROUTE_CONTEXT.set(None)
        try:
            path = scope.get('path', '')
            if path.startswith(_WORKSPACE_ROUTE_PREFIX):
                remainder = path[len(_WORKSPACE_ROUTE_PREFIX):]
                reference, separator, upstream_path = remainder.partition('/')
                allowed = (separator and _WORKSPACE_REFERENCE.fullmatch(reference or '')
                           and (upstream_path == 'backend-api/codex' or upstream_path.startswith('backend-api/codex/')))
                if not allowed:
                    if scope.get('type') == 'http':
                        await send({'type': 'http.response.start', 'status': 404, 'headers': [(b'content-length', b'0')]})
                        await send({'type': 'http.response.body', 'body': b''})
                        return
                    await send({'type': 'websocket.close', 'code': 4404})
                    return
                if not WORKSPACE_ROUTING_INSTALLED:
                    if scope.get('type') == 'http':
                        await send({'type': 'http.response.start', 'status': 503, 'headers': [(b'content-length', b'0')]})
                        await send({'type': 'http.response.body', 'body': b''})
                        return
                    await send({'type': 'websocket.close', 'code': 1013})
                    return
                rewritten_path = '/' + upstream_path
                routed_scope = dict(scope)
                routed_scope['path'] = rewritten_path
                routed_scope['raw_path'] = rewritten_path.encode('utf-8')
                routed_scope['state'] = {**(scope.get('state') or {}), 'hexigrid_workspace_ref': reference}
                _WORKSPACE_ROUTE_CONTEXT.set(_UNVERIFIED_WORKSPACE)
                return await self.app(routed_scope, receive, send)
            return await self.app(scope, receive, send)
        finally:
            _WORKSPACE_ROUTE_CONTEXT.reset(token)


def project_memberships(payload, selected_id, account_id):
    if not isinstance(payload, dict):
        raise ValueError('Invalid workspace response')
    accounts = payload.get('accounts')
    if isinstance(accounts, dict):
        accounts = list(accounts.values())
    if not isinstance(accounts, list):
        raise ValueError('Invalid workspace response')
    result = []
    for item in accounts:
        if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not item['id']:
            continue
        result.append({
            # Kept only inside the pool while requesting this workspace's usage.
            '_id': item['id'],
            'reference': workspace_reference(account_id, item['id']),
            'name': _text(item.get('name')),
            'plan': _text(item.get('plan_type'), 80),
            'structure': _text(item.get('structure'), 40),
            'selected': item['id'] == selected_id,
            'available': item.get('is_deactivated') is not True and item.get('can_access_with_session') is not False,
        })
    return result


def accounts_check_url(base):
    parsed = urlsplit(base)
    host = (parsed.hostname or '').lower()
    if parsed.scheme != 'https' or not (host == 'chatgpt.com' or host.endswith('.chatgpt.com')) or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('Workspace discovery is unavailable for this pool address')
    path = parsed.path.rstrip('/')
    if '/backend-api' not in path:
        path += '/backend-api'
    return f'https://{parsed.netloc}{path}/wham/accounts/check'


def install_workspace_status(app):
    import aiohttp
    from fastapi import Depends
    from app.core.auth.dashboard_access import Permission
    from app.core.auth.dependencies import require_dashboard_permission
    from app.core.clients.codex import CodexClient, create_codex_session
    from app.core.clients.headers import build_chatgpt_auth_headers
    from app.core.clients.http import lease_http_session
    from app.core.clients.usage import fetch_usage
    from app.core.config.settings import get_settings
    from app.core.crypto import TokenEncryptor
    from app.db.models import AccountStatus
    from app.db.session import get_background_session, detach_session_objects
    from app.modules.accounts.repository import AccountsRepository
    from app.modules.usage.updater import _resolve_upstream_route_for_account

    running = {}
    concurrency = asyncio.Semaphore(4)
    usage_concurrency = asyncio.Semaphore(4)

    async def check_memberships(account, token, route):
        url = accounts_check_url(get_settings().upstream_base_url)
        headers = build_chatgpt_auth_headers(token, account.chatgpt_account_id)
        if route is not None:
            client = CodexClient(create_codex_session())
            try:
                response = await client.request('GET', url, route=route, headers=headers, timeout=10, allow_redirects=False)
                if getattr(response, 'status', getattr(response, 'status_code', 0)) != 200:
                    raise ValueError('Workspace request failed')
                payload = response.json()
                if asyncio.iscoroutine(payload):
                    payload = await payload
            finally:
                await client.close()
        else:
            async with lease_http_session() as session:
                async with session.get(url, headers=headers, timeout=aiohttp.ClientTimeout(total=10), allow_redirects=False) as response:
                    if response.status != 200 or (response.content_length is not None and response.content_length > 2_000_000):
                        raise ValueError('Workspace request failed')
                    raw = await response.content.read(2_000_001)
                    if len(raw) > 2_000_000:
                        raise ValueError('Workspace response too large')
                    import json
                    payload = json.loads(raw)
        return project_memberships(payload, account.chatgpt_account_id, account.id)

    async def collect(account_id):
        async with get_background_session() as session:
            account = await AccountsRepository(session).get_by_id(account_id)
            if account is None or getattr(account, 'delete_requested_at', None) is not None:
                register_workspace_references(account_id, [])
                return {'status': 'missing', 'workspaces': []}
            if account.status in (AccountStatus.REAUTH_REQUIRED, AccountStatus.DEACTIVATED, AccountStatus.PAUSED):
                register_workspace_references(account_id, [])
                return {'status': 'sign_in_needed' if account.status == AccountStatus.REAUTH_REQUIRED else 'unavailable', 'workspaces': []}
            detach_session_objects(session)
        try:
            token = TokenEncryptor().decrypt(account.access_token_encrypted)
            route = await _resolve_upstream_route_for_account(account, operation='usage_refresh')
            memberships = await check_memberships(account, token, route)
            if not memberships:
                register_workspace_references(account_id, [])
                return {'status': 'unavailable', 'workspaces': []}
            register_workspace_references(account_id, memberships)
        except Exception:
            register_workspace_references(account_id, [])
            return {'status': 'unavailable', 'workspaces': []}
        async def collect_usage(workspace):
            workspace_id = workspace.pop('_id')
            workspace['usage'] = None
            if not workspace['available']:
                return
            try:
                async with usage_concurrency:
                    usage = await fetch_usage(access_token=token, account_id=workspace_id, route=route,
                                              allow_direct_egress=route is None, timeout_seconds=10, max_retries=0)
                workspace['usage'] = project_usage(usage)
            except Exception:
                pass
        await asyncio.gather(*(collect_usage(workspace) for workspace in memberships))
        return {'status': 'checked', 'checkedAt': datetime.now(timezone.utc).isoformat(), 'workspaces': memberships}

    async def get_status(account_id):
        async def limited():
            async with concurrency:
                return await collect(account_id)
        task = running.get(account_id)
        if task is None or task.done():
            task = asyncio.create_task(limited())
            running[account_id] = task
            task.add_done_callback(lambda done: running.pop(account_id, None) if running.get(account_id) is done else None)
        return await asyncio.shield(task)

    @app.get('/api/hexigrid/accounts/{account_id}/workspaces', dependencies=[Depends(require_dashboard_permission(Permission.ACCOUNTS_WRITE))])
    async def workspace_status(account_id: str):
        return {**await get_status(account_id), 'routingSupported': WORKSPACE_ROUTING_INSTALLED}

    # Codex LB registers its single-page-app catch-all during app creation.
    # Custom routes installed afterward must precede it or every GET is 404.
    route = app.router.routes.pop()
    index = next((i for i, item in enumerate(app.router.routes) if getattr(item, 'path', '') == '/{path:path}'), len(app.router.routes))
    app.router.routes.insert(index, route)
    app.add_middleware(WorkspacePathMiddleware)
    app.openapi_schema = None
