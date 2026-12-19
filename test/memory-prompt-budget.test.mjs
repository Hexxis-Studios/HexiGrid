import test from 'node:test';
import assert from 'node:assert/strict';
import { fitSection, fitWarningSection } from '../lib/memory-prompt-budget.mjs';

const parse = section => section.text.split('\n').slice(1).map(line => JSON.parse(line));

test('escaped brackets, control characters and emoji fit the exact UTF-8 budget', () => {
  const fact = Object.freeze({
    id: 'A', text: 'Start ' + '🚲["\n]'.repeat(300) + ' final correction',
    valid_while: 'Only while [current]', warning: 'Verify first'
  });
  const records = [fact, {id:'B', text:'A short second fact.'}];
  for (let budget = 0; budget <= 2000; budget += 7) {
    const result = fitSection('FACTS', records, budget);
    assert.ok(Buffer.byteLength(result.text) <= budget);
    assert.equal(result.included + result.omitted, records.length);
    assert.deepEqual(parse(result).map(row => row.id), result.ids);
    assert.doesNotMatch(result.text, /�|\[current\]/);
    for (const row of parse(result)) {
      if (row.id === 'A') {
        assert.equal(row.valid_while, fact.valid_while);
        assert.equal(row.warning, fact.warning);
        assert.equal(row.text_truncated, true);
        assert.match(row.text, /^Start .*?/);
        assert.ok(row.text.endsWith('correction'));
      }
    }
  }
});

test('reserve space for several facts, then expand by rank without changing stored text', () => {
  const rows = ['a','b','c'].map(id => ({id,text:id.repeat(900) + ' final change'}));
  const section = fitSection('FACTS',rows,860);
  assert.deepEqual(section.ids,['a','b','c']);
  const decoded = parse(section);
  assert.ok(decoded[0].text.length > decoded[1].text.length);
  for (const row of decoded) assert.ok(row.text.endsWith(' final change'));
  const full = fitSection('FACTS',rows,4000);
  assert.deepEqual(parse(full),rows);
  assert.equal(fitSection('FACTS',rows,Buffer.byteLength(full.text)).text,full.text);
});

test('a warning fits as a whole or is omitted, including its remedy', () => {
  const small = {id:'a', issue:'[incorrect]', remedy:'use the newer entry'};
  const section = fitWarningSection([{...small,issue:'🚲'.repeat(1100)},small]);
  assert.equal(section.omitted,1);
  assert.deepEqual(parse(section),[small]);
  assert.doesNotMatch(section.text,/\[incorrect\]/);
});
