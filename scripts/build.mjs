/* Build dispatcher.
 *
 * One source manifest and one shared file list, assembled into a
 * package per browser. The only per-target divergence so far is the
 * Gecko settings block, which Chrome tolerates with a warning but does
 * not need; the overlay in scripts/targets.json decides what each
 * target keeps or drops, so adding a target is a config change rather
 * than a code change.
 *
 * Output is deterministic: members are written in a fixed order with a
 * fixed timestamp, so rebuilding the same tree produces a byte-identical
 * archive. That is what makes "the shipped artifact matches the source"
 * a checkable claim rather than a hope.
 */

import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);

export const CONFIG_PATH = join(HERE, 'targets.json');

/* A fixed timestamp for every member. 1980-01-01 is the earliest a zip
 * timestamp can express, and using a constant is what keeps rebuilds
 * byte-identical. */
const FIXED_MTIME = new Date('1980-01-01T00:00:00Z');

/**
 * The build configuration.
 * @returns {Promise<object>}
 */
export async function loadConfig () {
    return JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
}

/**
 * Apply a target's manifest overlay.
 * @param {object} manifest the source manifest
 * @param {{ keep: string[], drop: string[] }} overlay
 * @returns {object} a new manifest
 */
export function applyOverlay (manifest, overlay) {
    const out = { ...manifest };
    for (const key of overlay.drop || []) delete out[key];
    for (const key of overlay.keep || []) {
        if (key in manifest) out[key] = manifest[key];
    }
    return out;
}

/**
 * Read every file the package needs, with the target's manifest
 * substituted for the source one.
 * @param {string} target
 * @param {object} [config]
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export async function collect (target, config) {
    const conf = config || await loadConfig();
    const overlay = conf.targets[target];
    if (!overlay) throw new Error(`no such build target: ${target}`);

    const source = JSON.parse(
        await readFile(join(ROOT, 'manifest.json'), 'utf8'));
    const manifest = applyOverlay(source, overlay);

    const files = {};
    const entries = [...new Set([...conf.shared, 'manifest.json'])].sort();

    for (const path of entries) {
        if (path === 'manifest.json') {
            files[path] = new TextEncoder().encode(
                `${JSON.stringify(manifest, null, 4)}\n`);
            continue;
        }
        files[path] = new Uint8Array(await readFile(join(ROOT, path)));
    }

    return files;
}

/**
 * Build one target's archive.
 * @param {string} target
 * @param {object} [config]
 * @returns {Promise<{ target: string, path: string, bytes: Uint8Array }>}
 */
export async function buildTarget (target, config) {
    const conf = config || await loadConfig();
    const files = await collect(target, conf);
    const version = JSON.parse(
        await readFile(join(ROOT, 'manifest.json'), 'utf8')).version;

    /* zipSync walks the object's own key order, so sorting the keys
     * here is what makes the archive deterministic. The zippable form
     * carries the fixed mtime. */
    const zippable = {};
    for (const name of Object.keys(files).sort()) {
        zippable[name] = [files[name], { mtime: FIXED_MTIME }];
    }

    const bytes = zipSync(zippable, { level: 9 });

    const outDir = join(ROOT, 'dist');
    await mkdir(outDir, { recursive: true });
    const path = join(outDir, `w3x-taborder-${version}-${target}.zip`);
    await writeFile(path, bytes);

    return { target, path, bytes };
}

/**
 * Parse `--target <name>` out of an argument list.
 * @param {string[]} argv
 * @returns {string[]} the targets to build, or every configured target
 */
export function parseTargets (argv, config) {
    const at = argv.indexOf('--target');
    if (at >= 0 && argv[at + 1]) return [argv[at + 1]];

    const eq = argv.find(arg => arg.startsWith('--target='));
    if (eq) return [eq.slice('--target='.length)];

    return Object.keys(config.targets);
}

/**
 * The entry point.
 * @param {string[]} [argv]
 * @returns {Promise<object[]>}
 */
export async function main (argv = process.argv.slice(2)) {
    const config = await loadConfig();
    const targets = parseTargets(argv, config);

    const built = [];
    for (const target of targets) {
        if (!config.targets[target]) {
            throw new Error(
                `unknown target "${target}"; known: ` +
                Object.keys(config.targets).join(', '));
        }
        const result = await buildTarget(target, config);
        const { size } = await stat(result.path);
        console.log(`${relative(ROOT, result.path)}  ${size} bytes`);
        built.push(result);
    }

    return built;
}

/* Only run when invoked as a script, so the tests can import the
 * pieces without building anything. */
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
