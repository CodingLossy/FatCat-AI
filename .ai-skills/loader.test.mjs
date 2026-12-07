// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
//
// Run: node --test .ai-skills/loader.test.mjs
// Fixture tests use synthetic placeholder files only; no real skill content is read here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkGate, createLoader, parseSimpleYaml, verifyVendorIntegrity } from './loader.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPEN = { UI_DESIGN_APPROVED: 'true', AI_SKILL_STAGE: 'ui_design' };

/** fs wrapper that records every path the loader touches. */
function recordingFs() {
    const touched = [];
    const wrap =
        (name) =>
        (p, ...rest) => {
            touched.push(String(p));
            return fs[name](p, ...rest);
        };
    return {
        touched,
        fs: {
            readFileSync: wrap('readFileSync'),
            realpathSync: wrap('realpathSync'),
            appendFileSync: wrap('appendFileSync'),
        },
    };
}

function makeFixture({ skillEnabled = true, moduleEnabled = true, stage = 'ui_design', hash } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-skills-'));
    fs.mkdirSync(path.join(root, 'vendor', 'demo'), { recursive: true });
    const body = 'FIXTURE-PLACEHOLDER-BODY';
    fs.writeFileSync(path.join(root, 'vendor', 'demo', 'entry.txt'), body);
    const sha = hash ?? createHash('sha256').update(body).digest('hex');
    fs.writeFileSync(
        path.join(root, 'registry.yaml'),
        `version: 1
skills:
  - name: demo
    install_path: vendor/demo
    stage: ${stage}
    enabled: ${skillEnabled}
    modules:
      - name: one
        entry: entry.txt
        sha256: ${sha}
        enabled: ${moduleEnabled}
      - name: escape
        entry: ../../registry.yaml
        sha256: ${sha}
        enabled: true
`,
    );
    return root;
}

const auditOf = (root) => path.join(root, 'audit.log');

test('gate: closed by default and for partial settings', () => {
    assert.equal(checkGate({}).open, false);
    assert.equal(checkGate({ UI_DESIGN_APPROVED: 'true' }).open, false);
    assert.equal(checkGate({ AI_SKILL_STAGE: 'ui_design' }).open, false);
    assert.equal(checkGate({ UI_DESIGN_APPROVED: 'TRUE', AI_SKILL_STAGE: 'ui_design' }).open, false);
    assert.equal(checkGate({ UI_DESIGN_APPROVED: 'true', AI_SKILL_STAGE: 'install' }).open, false);
    assert.equal(checkGate(OPEN).open, true);
});

test('real registry: every skill and module is disabled, stage=ui_design, hashes present', () => {
    const { fs: rfs, touched } = recordingFs();
    const loader = createLoader({ root: HERE, fs: rfs, env: {} });
    const meta = loader.listMetadata();
    assert.deepEqual(
        meta.map((s) => s.name),
        ['taste-skill', 'nicedesign', 'garden-skills'],
    );
    for (const s of meta) {
        assert.equal(s.enabled, false, `${s.name} must default to enabled=false`);
        assert.equal(s.stage, 'ui_design');
        assert.ok(s.modules.length > 0);
        assert.ok(
            s.modules.every((m) => m.enabled === false),
            `${s.name} modules must be disabled`,
        );
        assert.match(s.commit, /^[0-9a-f]{40}$/);
    }
    const registry = loader.readRegistry();
    for (const s of registry.skills) for (const m of s.modules) assert.match(m.sha256, /^[0-9a-f]{64}$/);
    // startup metadata read touches registry.yaml and nothing under vendor/
    assert.ok(touched.length > 0);
    assert.ok(
        touched.every((p) => p.endsWith('registry.yaml')),
        `unexpected reads: ${touched.join(', ')}`,
    );
});

test('real registry: module hashes agree with manifest.json (no vendor access)', () => {
    const { fs: rfs, touched } = recordingFs();
    const registry = createLoader({ root: HERE, fs: rfs, env: {} }).readRegistry();
    const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'manifest.json'), 'utf8'));
    for (const s of registry.skills) {
        assert.equal(manifest.skills[s.name].commit, s.commit);
        assert.equal(manifest.skills[s.name].tree_sha256, s.manifest_sha256);
        for (const m of s.modules)
            assert.equal(manifest.skills[s.name].files[m.entry], m.sha256, `${s.name}/${m.name}`);
    }
    assert.ok(touched.every((p) => !p.includes(`${path.sep}vendor${path.sep}`)));
});

test('real registry: loading is denied while the gate is closed and vendor is never opened', () => {
    const root = HERE;
    const { fs: rfs, touched } = recordingFs();
    const auditFile = path.join(os.tmpdir(), `ai-skills-audit-${process.pid}.log`);
    const loader = createLoader({ root, fs: rfs, env: {}, auditPath: auditFile });
    for (const [skill, mod] of [
        ['taste-skill', 'skill-core'],
        ['nicedesign', 'web-layout'],
        ['garden-skills', 'web-design-engineer'],
    ]) {
        assert.throws(
            () => loader.loadModule(skill, mod),
            (e) => e.code === 'SKILL_LOAD_DENIED',
        );
    }
    assert.ok(
        touched.every((p) => !p.includes(`${path.sep}vendor${path.sep}`)),
        'vendor must not be touched',
    );
    const lines = fs
        .readFileSync(auditFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.ok(lines.every((l) => l.allowed === false));
    fs.rmSync(auditFile, { force: true });
});

test('real registry: gate open still denied because enabled=false', () => {
    const auditFile = path.join(os.tmpdir(), `ai-skills-audit2-${process.pid}.log`);
    const { fs: rfs, touched } = recordingFs();
    const loader = createLoader({ root: HERE, fs: rfs, env: OPEN, auditPath: auditFile });
    assert.throws(() => loader.loadModule('taste-skill', 'skill-core'), /enabled=false/);
    assert.ok(touched.every((p) => !p.includes(`${path.sep}vendor${path.sep}`)));
    fs.rmSync(auditFile, { force: true });
});

test('fixture: loads only with gate open + skill enabled + module enabled + matching hash', () => {
    const root = makeFixture();
    const loader = (env) => createLoader({ root, env, auditPath: auditOf(root) });
    assert.throws(() => loader({}).loadModule('demo', 'one'), /gate closed/);
    assert.equal(loader(OPEN).loadModule('demo', 'one'), 'FIXTURE-PLACEHOLDER-BODY');
    assert.throws(() => loader(OPEN).loadModule('demo', 'missing'), /unknown or unregistered module/);
    assert.throws(() => loader(OPEN).loadModule('nope', 'one'), /unknown skill/);
    const log = fs
        .readFileSync(auditOf(root), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    assert.equal(log.filter((l) => l.allowed).length, 1);
});

test('fixture: skill disabled, module disabled, wrong stage are each denied', () => {
    for (const opts of [{ skillEnabled: false }, { moduleEnabled: false }, { stage: 'other' }]) {
        const root = makeFixture(opts);
        const loader = createLoader({ root, env: OPEN, auditPath: auditOf(root) });
        assert.throws(
            () => loader.loadModule('demo', 'one'),
            (e) => e.code === 'SKILL_LOAD_DENIED',
            JSON.stringify(opts),
        );
    }
});

test('fixture: hash mismatch and path traversal are denied', () => {
    const bad = makeFixture({ hash: 'a'.repeat(64) });
    assert.throws(
        () => createLoader({ root: bad, env: OPEN, auditPath: auditOf(bad) }).loadModule('demo', 'one'),
        /sha256 mismatch/,
    );
    const root = makeFixture();
    assert.throws(
        () => createLoader({ root, env: OPEN, auditPath: auditOf(root) }).loadModule('demo', 'escape'),
        /escapes install_path/,
    );
});

test('parseSimpleYaml: scalars, nested maps, list of maps', () => {
    const y = parseSimpleYaml(
        "a: 1\nb: true\nc: 'x y'\nd:\n    e: null\nl:\n    - name: p\n      v: false\n    - name: q\n      v: true\n",
    );
    assert.deepEqual(y, {
        a: 1,
        b: true,
        c: 'x y',
        d: { e: null },
        l: [
            { name: 'p', v: false },
            { name: 'q', v: true },
        ],
    });
});

test('verifyVendorIntegrity reports missing vendor files (fixture manifest)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-skills-int-'));
    fs.writeFileSync(
        path.join(root, 'manifest.json'),
        JSON.stringify({ skills: { demo: { files: { 'a.txt': 'x'.repeat(64) } } } }),
    );
    assert.deepEqual(verifyVendorIntegrity({ root }), ['demo/a.txt: missing']);
});
