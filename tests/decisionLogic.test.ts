import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

function loadCoreLogic() {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/);
  assert.ok(match, 'Expected <script id="core-logic"> block in index.html');

  const sandbox: Record<string, unknown> = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(match[1], sandbox, { filename: 'index.html#core-logic' });
  const api = sandbox.OrbitalLogic as any;
  assert.ok(api, 'Expected OrbitalLogic API to be attached to globalThis');
  return api;
}

const L = loadCoreLogic();

test('sample case CDM-2026-884 matches required defaults and AMBER-HIGH rule', () => {
  const res = L.evaluateDecision(L.SAMPLE_CASE);
  assert.equal(L.SAMPLE_CASE.caseId, 'CDM-2026-884');
  assert.equal(L.SAMPLE_CASE.tcaHours, 26);
  assert.equal(L.SAMPLE_CASE.missDistance, 420);
  assert.equal(L.SAMPLE_CASE.uncertainty, 650);
  assert.equal(res.hoursLeftToUpload, 14);
  assert.equal(res.level, 'AMBER-HIGH');
  assert.equal(res.ruleId, 2);
  assert.equal(
    res.recommendation,
    'Prepare the burn now, decide after the radar update'
  );
  assert.equal(res.missInsideUncertainty, true);
  assert.equal(res.overlapMeters, 230);
});

test('all 5 decision rules trigger in exact precedence order', () => {
  // Rule 1: Pc > 1e-4 and hoursLeft <= 0
  const r1 = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    tcaHours: 12,
    deadlineBeforeTca: 12,
    pcRaw: '2e-4',
  });
  assert.equal(r1.hoursLeftToUpload, 0);
  assert.equal(r1.level, 'RED');
  assert.equal(r1.ruleId, 1);
  assert.equal(
    r1.recommendation,
    'Upload deadline passed, escalate to mission control'
  );

  // Rule 1 with negative hoursLeft beats radar update
  const r1neg = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    tcaHours: 10,
    deadlineBeforeTca: 12,
    radarScheduled: true,
    radarHours: 1,
    pcRaw: '5e-4',
  });
  assert.equal(r1neg.level, 'RED');
  assert.equal(r1neg.ruleId, 1);

  // Rule 2: Pc > 1e-4 and radar arrives strictly before deadline
  const r2 = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    tcaHours: 20,
    deadlineBeforeTca: 12, // 8h left
    radarScheduled: true,
    radarHours: 7.9,
    pcRaw: '1.1e-4',
  });
  assert.equal(r2.level, 'AMBER-HIGH');
  assert.equal(r2.ruleId, 2);

  // Rule 3: Pc > 1e-4 and radar arrives AT deadline (not before)
  const r3eq = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    tcaHours: 20,
    deadlineBeforeTca: 12, // 8h left
    radarScheduled: true,
    radarHours: 8,
    pcRaw: '1.1e-4',
  });
  assert.equal(r3eq.level, 'RED');
  assert.equal(r3eq.ruleId, 3);
  assert.equal(r3eq.recommendation, 'Upload avoidance burn now');

  // Rule 3: Pc > 1e-4 and no radar scheduled
  const r3none = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    tcaHours: 20,
    deadlineBeforeTca: 12,
    radarScheduled: false,
    pcRaw: '3e-4',
  });
  assert.equal(r3none.level, 'RED');
  assert.equal(r3none.ruleId, 3);

  // Rule 4: Pc == 1e-4 (not > 1e-4) and miss == uncertainty
  const r4 = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    pcRaw: '1e-4',
    missDistance: 500,
    uncertainty: 500,
  });
  assert.equal(r4.level, 'YELLOW');
  assert.equal(r4.ruleId, 4);
  assert.equal(r4.recommendation, 'Monitor, do not burn yet');

  // Rule 5: Pc <= 1e-4 and miss > uncertainty
  const r5 = L.evaluateDecision({
    ...L.SAMPLE_CASE,
    pcRaw: '9.9e-5',
    missDistance: 900,
    uncertainty: 300,
  });
  assert.equal(r5.level, 'GREEN');
  assert.equal(r5.ruleId, 5);
  assert.equal(r5.recommendation, 'No action needed');
});

test('parsePc accepts scientific, Unicode multiplication, and decimal forms and rejects invalid input', () => {
  assert.ok(Math.abs(L.parsePc('8.5e-4') - 0.00085) < 1e-12);
  assert.ok(Math.abs(L.parsePc('8.5×10^-4') - 0.00085) < 1e-12);
  assert.ok(Math.abs(L.parsePc('8.5 x 10^-4') - 0.00085) < 1e-12);
  assert.ok(Math.abs(L.parsePc('10^-4') - 0.0001) < 1e-12);
  assert.ok(Math.abs(L.parsePc('0.00085') - 0.00085) < 1e-12);
  assert.ok(Number.isNaN(L.parsePc('abc')));
  assert.ok(Number.isNaN(L.parsePc('')));
  assert.ok(Number.isNaN(L.parsePc('1.2e')));
});

test('formatOneInN formats collision odds cleanly', () => {
  assert.equal(L.formatOneInN(8.5e-4), '1 in 1,176');
  assert.equal(L.formatOneInN(1e-4), '1 in 10,000');
  assert.equal(L.formatOneInN(2.1e-5), '1 in 47,619');
  assert.equal(L.formatOneInN(0), '0 (no collision estimated)');
});

test('validateInputs flags invalid values clearly', () => {
  const valid = L.validateInputs(L.SAMPLE_CASE);
  assert.equal(valid.valid, true);

  const invalid = L.validateInputs({
    ...L.SAMPLE_CASE,
    pcRaw: 'not-a-number',
    missDistance: -10,
    fuelPercent: 150,
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.pcInput);
  assert.ok(invalid.errors.missDistance);
  assert.ok(invalid.errors.fuelPercent);
});

test('applyRadarUpdate subtracts elapsed hours and updates comparison rows', () => {
  const beforeData = L.SAMPLE_CASE;
  const beforeRes = L.evaluateDecision(beforeData);

  const { updatedData } = L.applyRadarUpdate(beforeData, {
    missDistance: 1200,
    uncertainty: 280,
    pcRaw: '2.1e-5',
    hoursElapsed: 5,
    nextRadarHours: null,
  });
  assert.equal(updatedData.tcaHours, 21);
  assert.equal(updatedData.missionPassHours, 13);
  assert.equal(updatedData.radarScheduled, false);

  const afterRes = L.evaluateDecision(updatedData);
  assert.equal(afterRes.level, 'GREEN');

  const rows = L.buildComparisonRows(beforeData, beforeRes, updatedData, afterRes);
  assert.equal(rows.length, 5);
  assert.match(rows[0].change, /farther/);
  assert.match(rows[2].change, /lower risk/);
  assert.match(rows[4].change, /Improved/);
});

test('buildWhyReasons and buildNextThreeChecks always produce 4 reasons and 3 tailored checks', () => {
  const res = L.evaluateDecision(L.SAMPLE_CASE);
  const reasons = L.buildWhyReasons(L.SAMPLE_CASE, res);
  assert.equal(reasons.length, 4);
  assert.match(reasons[0].body, /1 in 1,176/);
  assert.match(reasons[0].body, /8\.5× above/);
  assert.match(reasons[1].body, /420 m/);
  assert.match(reasons[1].body, /±650 m/);
  assert.match(reasons[2].body, /18%/);
  assert.match(reasons[3].body, /coastal flood-mapping pass over southern Bangladesh/);

  const checks = L.buildNextThreeChecks(L.SAMPLE_CASE, res);
  assert.equal(checks.length, 3);
  assert.ok(checks.every((c: { title: string; desc: string }) => c.title && c.desc));
});
