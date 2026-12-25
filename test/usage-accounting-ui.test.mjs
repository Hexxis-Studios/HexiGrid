import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const script = await readFile(new URL('../public/view-renderers.js', import.meta.url), 'utf8');
const appScript = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const pageMarkup = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const usageApiSource = await readFile(new URL('../lib/usage-report.mjs', import.meta.url), 'utf8');
const at = Date.parse('2026-09-30T01:00:00Z');
function fixture({ hostileLocale = false } = {}) {
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', innerHTML: '', dataset: {} }); return nodes.get(id); };
  const state = { usagePeriod: 'day', data: { agents: [{ id: 'a', name: 'Same', label: 'Same · a' }, { id: 'b', name: 'Same', label: 'Same · b' }], usage: [] } };
  class Clock extends Date {
    static now() { return at; }
    toLocaleTimeString(...args) { return hostileLocale ? '<hour & "label">' : super.toLocaleTimeString(...args); }
    toLocaleDateString(...args) { return hostileLocale ? '<date & "label">' : super.toLocaleDateString(...args); }
    toLocaleString(...args) { return hostileLocale ? '<local & "interval">' : super.toLocaleString(...args); }
  }
  const context = { window: {}, Date: Clock, agentListLabel: item => item.label };
  vm.runInNewContext(script, context);
  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]);
  const render = () => context.window.HexiGridViewRenderers.renderUsage({ state, $, $$: () => [], escapeHtml, agent: id => state.data.agents.find(item => item.id === id), avatarMarkup: () => '', levelClass: () => 'level' });
  const record = (agentId, hoursAgo, inputTokens, outputTokens, estimated) => ({ agentId, createdAt: new Date(at - hoursAgo * 3600000).toISOString(), inputTokens, outputTokens, estimated });
  return { state, $, render, record, report: options => context.window.HexiGridViewRenderers.agentUsageReport(state.data, { endAt: at, ...options }) };
}
function attribute(markup, name) {
  const value = markup.match(new RegExp(`${name}="([^"]*)"`))?.[1];
  return value?.replaceAll('&quot;', '"').replaceAll('&#039;', "'").replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&') ?? null;
}
test('rolling usage totals and chart include exact boundary once and exclude future/expired records', () => {
  const { state, $, render, record } = fixture();
  state.data.usage = [record('a', 24, 10, 1, false), record('a', 2, 20, 2, false), record('a', 0, 30, 3, false), record('a', 25, 999, 0, false), record('a', -1, 999, 0, false)];
  render();
  assert.equal($('#usageTotal').textContent, '66');
  assert.match($('#usageChartTitle').textContent, /Last 24 hours.*2-hour intervals/);
  const controls = [...$('#usageChart').innerHTML.matchAll(/<button\b[^>]*>/g)].map(match => match[0]);
  const chartCounts = controls.map(markup => Number(attribute(markup, 'aria-label').match(/ · ([\d,]+) tokens · Local interval:/)[1].replaceAll(',', '')));
  assert.equal(chartCounts.length, 12);
  assert.equal(chartCounts.reduce((sum, count) => sum + count, 0), 66);
  const latest = controls.at(-1);
  const localOptions = { dateStyle: 'medium', timeStyle: 'short' };
  const expectedDetail = `${new Date(at).toLocaleTimeString([], { hour: 'numeric' })} · 55 tokens · Local interval: ${new Date(at - 2 * 3600000).toLocaleString([], localOptions)} → ${new Date(at).toLocaleString([], localOptions)} · Provider-reported tokens`;
  assert.equal(attribute(latest, 'aria-label'), expectedDetail);
  assert.equal(attribute(latest, 'data-usage-detail'), expectedDetail);
  assert.match(latest, /type="button"/);
  assert.equal($('#usageChart').dataset.columns, '12');
});

test('chart buttons expose zero values, safely escaped labels, and native focus semantics', () => {
  const { $, render } = fixture({ hostileLocale: true });
  render();
  const controls = [...$('#usageChart').innerHTML.matchAll(/<button\b[^>]*>/g)].map(match => match[0]);
  assert.equal(controls.length, 12);
  assert.ok(controls.every(markup => /aria-label=".*0 tokens · Local interval:/.test(markup)));
  assert.match($('#usageChart').innerHTML, /<span class="usage-bar-value">0<\/span>/);
  assert.match($('#usageChart').innerHTML, /<i class="level" hidden aria-hidden="true"><\/i>/);
  assert.match(controls[0], /data-usage-detail="&lt;hour &amp; &quot;label&quot;&gt; · 0 tokens · Local interval: &lt;local &amp; &quot;interval&quot;&gt; → &lt;local &amp; &quot;interval&quot;&gt; · No requests recorded"/);
  assert.doesNotMatch(controls[0], /(?:aria-label|data-usage-detail)="</);
  assert.match(appScript, /document\.addEventListener\("focusin", \(event\) => \{[\s\S]*?#usageChartDetail/);
  assert.match(appScript, /const usageBar = event\.target\.closest\("#usageChart \[data-usage-detail\]"\);/);
  assert.match(pageMarkup, /id="usageChartDetail" class="usage-chart-detail" role="status"/);
  assert.match(pageMarkup, /id="usageChart"[\s\S]*?role="group"/);
});

test('usage remains token-only and clearly separates local counts from provider billing', () => {
  const { state, $, render, record, report } = fixture();
  state.data.usage = [record('a', 1, 3000, 2000, false)];
  state.data.usageBudget = { limit: 10000, remaining: 5000, flag: 'under-budget' };
  render();

  assert.equal($('#usageTotal').textContent, '5,000');
  assert.doesNotMatch(JSON.stringify(report({ days: 1 })), /currency|price|cost|bill|usd/i);
  assert.doesNotMatch([$('#usageTotal').textContent, $('#usageBudgetFeedback').textContent, $('#usageTotalMetering').textContent].join(' '), /(?:\$|€|£|¥)\s?\d/u);
  const usageHeader = pageMarkup.slice(pageMarkup.indexOf('<section id="view-usage"'), pageMarkup.indexOf('<div class="usage-controls panel">'));
  assert.doesNotMatch(usageHeader, /<p\b/i);
  assert.match(pageMarkup, /this is not a spending cap/i);
  assert.match(usageApiSource, /This is not provider billing, subscription quota or purchased credit balance/);
  assert.match(pageMarkup, /Provider quotas and purchased credits stay separate/);
});

test('rendering a new period or agent filter clears the previous chart detail', () => {
  const { state, $, render } = fixture();
  render();
  $('#usageChartDetail').textContent = 'Old chart value';
  state.usagePeriod = 'week';
  render();
  assert.equal($('#usageChartDetail').textContent, 'Select a bar for its count and time range.');
  assert.equal($('#usageChart').dataset.columns, '7');
  $('#usageChartDetail').textContent = 'Old chart value';
  $('#usageAgentFilter').value = 'a';
  render();
  assert.equal($('#usageChartDetail').textContent, 'Select a bar for its count and time range.');
  assert.equal($('#usageAgentFilter').value, 'a');
  state.usagePeriod = 'month';
  render();
  assert.equal($('#usageChart').dataset.columns, '30');
});
test('a narrow monthly chart opens on recorded use and keeps a manual scroll on refresh', () => {
  const { state, $, render, record } = fixture();
  const chart = $('#usageChart');
  Object.assign(chart, { clientWidth: 300, scrollWidth: 1500,
    children: Array.from({ length: 30 }, (_, i) => ({ offsetLeft: 24 + i * 50, offsetWidth: 44 })) });
  state.usagePeriod = 'month';
  state.data.usage = [record('a', 25 * 24, 21, null, false), record('b', 1, null, null, null)];
  render();
  assert.equal(chart.scrollLeft, 122);
  assert.match($('#usageChartDetail').textContent, /more dates/);
  assert.equal($('#usageOutput').textContent, '—');
  chart.scrollLeft = 590;
  render();
  assert.equal(chart.scrollLeft, 590);
  $('#usageAgentFilter').value = 'b';
  render();
  assert.equal(chart.scrollLeft, 1200);
  assert.equal($('#usageInput').textContent, '—');
  assert.equal($('#usageOutput').textContent, '—');
});
test('agent filter and metering labels agree for exact, estimated and unattributed records', () => {
  const { state, $, render, record } = fixture();
  state.data.usage = [record('a', 1, 10, 1, false), record('b', 1, 20, 2, true), record('gone', 1, 30, 3, undefined)];
  render();
  assert.equal($('#usageTotalMetering').textContent, 'Includes estimates');
  assert.match($('#usageAgentBreakdown').innerHTML, /Same · a.*11 tokens · Provider-reported tokens/);
  assert.match($('#usageAgentBreakdown').innerHTML, /Same · b.*22 tokens · Includes estimates/);
  assert.match($('#usageAgentBreakdown').innerHTML, /Removed agent · gone.*33 tokens · Metering source not recorded/);
  $('#usageAgentFilter').value = 'a'; render();
  assert.equal($('#usageTotal').textContent, '11');
  assert.equal($('#usageTotalMetering').textContent, 'Provider-reported tokens');
  assert.doesNotMatch($('#usageAgentBreakdown').innerHTML, /Same · b/);
});
test('unconfirmed provider reservations are labeled and remain visible in the usage report', () => {
  const { state, $, render, record, report } = fixture();
  state.data.usage = [{ ...record('a', 1, 12, 8, true), unconfirmed: true }];
  render();
  assert.match($('#usageAgentBreakdown').innerHTML, /Includes unconfirmed estimates/);
  assert.equal($('#usageTotalMetering').textContent, 'Includes unconfirmed estimates');
  assert.equal(report({ days: 1 }).unconfirmedRequests, 1);
});

test('unknown usage stays distinct from zero, failed estimates and subsequent backup successes', () => {
  const { state, $, render, record, report } = fixture();
  const failed = { ...record('a',1,null,null,null), unconfirmed:true, attemptStatus:'failed' };
  const rejected = { ...record('a',1,null,null,null), attemptStatus:'rejected' };
  state.data.usage = [failed,rejected];
  render();
  assert.equal($('#usageTotal').textContent, '—');
  assert.match($('#usageTotalMetering').textContent, /unavailable · 1 failed · 1 rejected/);
  assert.doesNotMatch($('#usageAgentBreakdown').innerHTML, /0 tokens|NaN|0%|estimates/);
  state.data.usage.push(record('a',1,400,65,false));
  render();
  assert.equal($('#usageTotal').textContent,'465');
  assert.match($('#usageTotalMetering').textContent, /Partial token count · 1 failed · 1 rejected/);
  const result = report({days:1});
  assert.equal(result.requests,3);
  assert.equal(result.agents[0].rejectedRequests,1);
  assert.equal(result.failedRequests,1);
  const ctx = {window:{}};
  vm.runInNewContext(script, ctx);
  const row = ctx.window.HexiGridViewRenderers.taskHistoryHtml({id:'task'}, [{id:'run',taskId:'task',
    status:'completed',usage:[failed,rejected,{model:'backup',inputTokens:400,outputTokens:65}]}]);
  assert.match(row,/Request failed · Token count unavailable.*Request rejected · Token count unavailable.*backup · 400 in \/ 65 out/);
});
test('removed selected agent resets to all before accounting; empty known agent stays empty', () => {
  const { state, $, render, record } = fixture();
  state.data.usage = [record('a', 1, 10, 1, false)];
  $('#usageAgentFilter').value = 'removed'; render();
  assert.equal($('#usageAgentFilter').value, 'all');
  assert.equal($('#usageTotal').textContent, '11');
  $('#usageAgentFilter').value = 'b'; render();
  assert.equal($('#usageTotal').textContent, '0');
  assert.match($('#usageAgentBreakdown').innerHTML, /No requests recorded/);
});

test('assistant usage can be isolated without including other agents or expired records', () => {
  const { state, $, render, record } = fixture();
  state.data.usage = [record(null, 1, 10, 2, true), record('a', 1, 50, 5, false), record(null, 25, 999, 0, true)];
  $('#usageAgentFilter').value = 'assistant'; render();
  assert.equal($('#usageAgentFilter').value, 'assistant');
  assert.equal($('#usageTotal').textContent, '12');
  assert.match($('#usageAgentBreakdown').innerHTML, /HexiGrid assistant.*12 tokens · Includes estimates/);
  assert.doesNotMatch($('#usageAgentBreakdown').innerHTML, /Same · a/);
});
test('structured agent report preserves exact identity and counts without copying private usage fields', () => {
  const { state, record, report } = fixture();
  state.data.usage = [{ ...record('a', 1, 10, 1, false), inputText: 'private prompt', outputText: 'private reply', credential: 'private secret' }, record('b', 1, 20, 2, true), record('a', 25, 50, 5, false)];
  const day = report({ days: 1 });
  assert.equal(day.requests, 2);
  assert.equal(day.inputTokens + day.outputTokens, 33);
  assert.deepEqual(Array.from(day.agents, item => item.agentId), ['a', 'b']);
  assert.equal(day.agents[0].metering, 'Provider-reported tokens');
  assert.equal(day.agents[1].metering, 'Includes estimates');
  assert.equal(report({ days: 7 }).requests, 3);
  assert.doesNotMatch(JSON.stringify(day), /private|inputText|outputText|credential/);
});

test('usage refresh preserves an edited budget and its stale-write baseline until explicitly reloaded', () => {
  const { state, $, render } = fixture();
  const input = $('#usageBudgetInput'); input.dataset = {};
  state.data.usageBudget = { limit: 100, flag: 'under-budget', remaining: 100 };
  render(); assert.equal(input.value, 100); assert.equal(input.dataset.expectedTokens, '100');
  input.value = '200'; input.dataset.edited = 'true';
  state.data.usageBudget.limit = 300;
  render(); assert.equal(input.value, '200'); assert.equal(input.dataset.expectedTokens, '100');
  input.dataset.edited = 'false'; render();
  assert.equal(input.value, 300); assert.equal(input.dataset.expectedTokens, '300');
});
