// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
//
// Project-level AI skill loader (install phase).
//
// - Startup reads registry METADATA only (registry.yaml). It never opens anything under vendor/.
// - A skill module is read only when ALL of these hold:
//     1. env UI_DESIGN_APPROVED === 'true' and env AI_SKILL_STAGE === 'ui_design'
//     2. the skill's stage equals the current AI_SKILL_STAGE
//     3. the skill AND the module are enabled in registry.yaml
//     4. the module path stays inside the skill's install_path (no traversal, no symlink escape)
//     5. the file's sha256 matches the hash recorded in registry.yaml
// - Nothing in a skill is ever executed. This module only returns file text to the caller.
// - Every load attempt (allowed or denied) is appended to audit.log as one JSON line.

import nodeFs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REQUIRED_STAGE = 'ui_design';

// ---------------------------------------------------------------------------------------------
// Minimal YAML subset parser: block maps, block lists, "- key: value" list-of-maps, scalars.
// registry.yaml is generated in this subset; no anchors, flow style or multi-line scalars.
// ---------------------------------------------------------------------------------------------
function parseScalar(raw) {
    const v = raw.trim();
    if (v === '' || v === 'null' || v === '~') return null;
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
    if (v === '[]') return [];
    if (v === '{}') return {};
    return v;
}

export function parseSimpleYaml(text) {
    const lines = text
        .split(/\r?\n/)
        .map((line) => ({ raw: line, indent: line.length - line.trimStart().length, body: line.trim() }))
        .filter((l) => l.body !== '' && !l.body.startsWith('#'));
    let pos = 0;

    function splitKey(body) {
        const m = body.match(/^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/);
        return m ? { key: m[1], rest: m[2] ?? '' } : null;
    }

    function parseBlock(indent) {
        if (pos >= lines.length) return null;
        return lines[pos].body.startsWith('- ') || lines[pos].body === '-' ? parseList(indent) : parseMap(indent);
    }

    function parseMap(indent, seed) {
        const obj = seed ?? {};
        while (pos < lines.length && lines[pos].indent === indent && !lines[pos].body.startsWith('- ')) {
            const kv = splitKey(lines[pos].body);
            if (!kv) throw new Error(`registry parse error near: ${lines[pos].body}`);
            pos++;
            if (kv.rest !== '') {
                obj[kv.key] = parseScalar(kv.rest);
            } else if (pos < lines.length && lines[pos].indent > indent) {
                obj[kv.key] = parseBlock(lines[pos].indent);
            } else if (pos < lines.length && lines[pos].indent === indent && lines[pos].body.startsWith('- ')) {
                obj[kv.key] = parseList(indent);
            } else {
                obj[kv.key] = null;
            }
        }
        return obj;
    }

    function parseList(indent) {
        const arr = [];
        while (pos < lines.length && lines[pos].indent === indent && lines[pos].body.startsWith('-')) {
            const rest = lines[pos].body.slice(1).trim();
            const kv = rest === '' ? null : splitKey(rest);
            if (kv) {
                // list item that opens a map: the first key sits on the dash line
                const itemIndent = indent + 2;
                lines[pos] = { raw: lines[pos].raw, indent: itemIndent, body: rest };
                arr.push(parseMap(itemIndent));
            } else {
                pos++;
                arr.push(parseScalar(rest));
            }
        }
        return arr;
    }

    const root = parseBlock(lines.length ? lines[0].indent : 0);
    return root ?? {};
}

// ---------------------------------------------------------------------------------------------
// Gate
// ---------------------------------------------------------------------------------------------
export function checkGate(env = process.env) {
    const approved = env.UI_DESIGN_APPROVED === 'true';
    const stage = env.AI_SKILL_STAGE ?? '';
    const open = approved && stage === REQUIRED_STAGE;
    return {
        open,
        stage,
        approved,
        reason: open
            ? 'gate open'
            : `gate closed: need UI_DESIGN_APPROVED=true and AI_SKILL_STAGE=${REQUIRED_STAGE} (got approved=${approved}, stage='${stage}')`,
    };
}

// ---------------------------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------------------------
export function createLoader({
    root = HERE,
    fs = nodeFs,
    env = process.env,
    auditPath = path.join(root, 'audit.log'),
    now = () => new Date(),
} = {}) {
    const registryPath = path.join(root, 'registry.yaml');

    function audit(entry) {
        try {
            fs.appendFileSync(auditPath, JSON.stringify({ time: now().toISOString(), ...entry }) + '\n');
        } catch {
            // audit failures must never turn a denied load into an allowed one
        }
    }

    /** Reads registry.yaml ONLY. Never touches vendor/. */
    function readRegistry() {
        const registry = parseSimpleYaml(fs.readFileSync(registryPath, 'utf8'));
        if (!registry || !Array.isArray(registry.skills)) throw new Error('registry.yaml: missing skills list');
        return registry;
    }

    /** Metadata summary for startup logging: names, stage, enabled flags, module names. No file bodies. */
    function listMetadata() {
        const registry = readRegistry();
        return registry.skills.map((s) => ({
            name: s.name,
            role: s.role ?? null,
            source: s.source,
            commit: s.commit,
            license: s.license,
            install_path: s.install_path,
            stage: s.stage,
            enabled: s.enabled === true,
            modules: (s.modules ?? []).map((m) => ({ name: m.name, enabled: m.enabled === true })),
            recipes: (s.recipes ?? []).map((r) => r.name),
        }));
    }

    function deny(skill, module, reason) {
        audit({ action: 'load', skill, module, allowed: false, reason });
        const err = new Error(`skill load denied (${skill}/${module}): ${reason}`);
        err.code = 'SKILL_LOAD_DENIED';
        throw err;
    }

    /** Gated load of one module's entry file. Returns the file text; never executes anything. */
    function loadModule(skillName, moduleName) {
        const gate = checkGate(env);
        if (!gate.open) deny(skillName, moduleName, gate.reason);

        const registry = readRegistry();
        const skill = registry.skills.find((s) => s.name === skillName);
        if (!skill) deny(skillName, moduleName, 'unknown skill');
        if (skill.stage !== gate.stage) deny(skillName, moduleName, `skill stage '${skill.stage}' != '${gate.stage}'`);
        if (skill.enabled !== true) deny(skillName, moduleName, 'skill enabled=false');
        const mod = (skill.modules ?? []).find((m) => m.name === moduleName);
        if (!mod) deny(skillName, moduleName, 'unknown or unregistered module');
        if (mod.enabled !== true) deny(skillName, moduleName, 'module enabled=false');
        if (typeof mod.sha256 !== 'string' || mod.sha256.length !== 64)
            deny(skillName, moduleName, 'module has no sha256');

        const installRoot = path.resolve(root, skill.install_path);
        const target = path.resolve(installRoot, mod.entry);
        if (target !== installRoot && !target.startsWith(installRoot + path.sep)) {
            deny(skillName, moduleName, 'path escapes install_path');
        }
        let real;
        try {
            real = fs.realpathSync(target);
            const realRoot = fs.realpathSync(installRoot);
            if (!real.startsWith(realRoot + path.sep)) deny(skillName, moduleName, 'symlink escapes install_path');
        } catch (e) {
            if (e.code === 'SKILL_LOAD_DENIED') throw e;
            deny(skillName, moduleName, `entry not readable: ${e.code ?? e.message}`);
        }
        const data = fs.readFileSync(real);
        const actual = createHash('sha256').update(data).digest('hex');
        if (actual !== mod.sha256) deny(skillName, moduleName, 'sha256 mismatch (vendor file changed)');

        audit({ action: 'load', skill: skillName, module: moduleName, allowed: true, sha256: actual });
        return data.toString('utf8');
    }

    return { readRegistry, listMetadata, loadModule, gate: () => checkGate(env) };
}

/** Manual integrity check: hashes vendor files listed in manifest.json; prints nothing from file bodies. */
export function verifyVendorIntegrity({ root = HERE, fs = nodeFs } = {}) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    const problems = [];
    for (const [skill, info] of Object.entries(manifest.skills)) {
        for (const [rel, expected] of Object.entries(info.files)) {
            const file = path.join(root, 'vendor', skill, rel);
            try {
                const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
                if (actual !== expected) problems.push(`${skill}/${rel}: hash mismatch`);
            } catch {
                problems.push(`${skill}/${rel}: missing`);
            }
        }
    }
    return problems;
}

// ---------------------------------------------------------------------------------------------
// CLI:  node .ai-skills/loader.mjs <list | gate | load <skill> <module> | verify-vendor>
// ---------------------------------------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [cmd, skill, mod] = process.argv.slice(2);
    const loader = createLoader();
    try {
        if (cmd === 'list' || cmd === undefined) {
            console.log(JSON.stringify({ gate: loader.gate(), skills: loader.listMetadata() }, null, 2));
        } else if (cmd === 'gate') {
            console.log(JSON.stringify(loader.gate(), null, 2));
        } else if (cmd === 'load') {
            process.stdout.write(loader.loadModule(skill, mod));
        } else if (cmd === 'verify-vendor') {
            const problems = verifyVendorIntegrity();
            console.log(problems.length ? problems.join('\n') : 'vendor matches manifest.json');
            process.exitCode = problems.length ? 1 : 0;
        } else {
            console.error('usage: loader.mjs <list | gate | load <skill> <module> | verify-vendor>');
            process.exitCode = 2;
        }
    } catch (e) {
        console.error(e.message);
        process.exitCode = 1;
    }
}
