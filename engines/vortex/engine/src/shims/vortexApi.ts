import * as fs from 'fs';
import * as path from 'path';
import { state } from '../state';
import { VORTEX_VERSION } from '../vortexVersion';

function unsupported(name: string): any {
    const fn: any = function () {
        throw new Error(`${name} is not available in unified-library's Vortex engine`);
    };
    return new Proxy(fn, {
        get: (t, p) => (p === 'prototype' || p === 'name' || p === Symbol.hasInstance ? Reflect.get(t, p) : unsupported(`${name}.${String(p)}`)),
    });
}

function noop() {
    return undefined;
}

class CustomError extends Error {
    constructor(message: string, public details?: unknown) {
        super(message);
        this.name = new.target.name;
    }
}
class ProcessCanceled extends CustomError {}
class DataInvalid extends CustomError {}
class UserCanceled extends CustomError {}
class SetupError extends CustomError {}
class NotFound extends CustomError {}
class GameNotFound extends CustomError {}
class UnsupportedOperatingSystem extends CustomError {}

const WRITES = new Set([
    'writeFile', 'appendFile', 'mkdir', 'rm', 'rmdir', 'unlink', 'rename', 'copyFile', 'cp', 'symlink', 'link',
    'truncate', 'chmod', 'utimes', 'ensureDir', 'ensureDirWritable', 'remove', 'copy', 'writeFileAtomic', 'ensureFile', 'move', 'open',
]);
function underGame(p: string): boolean {
    const game = state.current.gamePath;
    if (!game) return false;
    const rel = path.relative(path.resolve(game), path.resolve(p));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function guard(name: string, args: unknown[]) {
    if (!WRITES.has(name.replace(/(Async|Sync)$/, ''))) return;
    for (const a of args) {
        if (typeof a === 'string' && underGame(a)) {
            throw new Error(`Refused: ${name} on ${a}. unified-library never writes into a game folder.`);
        }
    }
}

const promisified = (name: string) => (...args: any[]) =>
    new Promise((resolve, reject) => {
        try {
            guard(name, args);
        } catch (e) {
            return reject(e);
        }
        const fn = (fs as any)[name];
        if (typeof fn !== 'function') return reject(new Error(`fs.${name} does not exist`));
        fn(...args, (err: Error | null, value: unknown) => (err ? reject(err) : resolve(value)));
    });

const fsApi: any = new Proxy(
    {
        ensureDirAsync: async (p: string) => (guard('ensureDir', [p]), void fs.mkdirSync(p, { recursive: true })),
        ensureDirWritableAsync: async (p: string) => (guard('ensureDir', [p]), void fs.mkdirSync(p, { recursive: true })),
        removeAsync: async (p: string) => (guard('remove', [p]), fs.rmSync(p, { recursive: true, force: true })),
        copyAsync: async (src: string, dest: string) => {
            guard('copy', [dest]);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.cpSync(src, dest, { recursive: true });
        },
        writeFileAsync: async (p: string, data: any, opts?: any) => {
            guard('writeFile', [p]);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, data, opts);
        },
    } as Record<string, unknown>,
    {
        get(target, prop: string) {
            if (prop in target) return target[prop];
            if (typeof prop === 'string' && prop.endsWith('Async')) return promisified(prop.slice(0, -5));
            const real = (fs as any)[prop];
            if (real === undefined) return unsupported(`fs.${prop}`);
            return typeof real === 'function' && WRITES.has(prop.replace(/Sync$/, ''))
                ? (...args: unknown[]) => (guard(prop, args), real(...args))
                : real;
        },
    },
);

function sanitizeFilename(input: string): string {
    return input.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
}

function getSafe(obj: any, p: Array<string | number>, fallback: unknown) {
    let cur = obj;
    for (const key of p) {
        if (cur === undefined || cur === null || typeof cur !== 'object') return fallback;
        cur = cur[key];
    }
    return cur === undefined ? fallback : cur;
}

const gameStoreHelper = {
    findByAppId: async (id: string | string[]) => {
        throw new GameNotFound(`game ${[id].flat().join(',')} is located by unified-library, not by the extension`);
    },
    findByName: async (name: string) => {
        throw new GameNotFound(`game ${name} is located by unified-library, not by the extension`);
    },
    find: async () => [],
    isGameInstalled: async () => false,
    launchGameStore: async () => undefined,
    getGameStore: () => undefined,
    registerGameStore: noop,
};

async function walk(dir: string, cb: (entries: Array<{ filePath: string; isDirectory: boolean; size: number }>) => unknown) {
    const out: Array<{ filePath: string; isDirectory: boolean; size: number }> = [];
    const recurse = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name);
            const st = fs.lstatSync(full);
            out.push({ filePath: full, isDirectory: e.isDirectory(), size: st.size });
            if (e.isDirectory()) recurse(full);
        }
    };
    recurse(dir);
    await cb(out);
}

const util: any = new Proxy(
    {
        GameStoreHelper: gameStoreHelper,
        ProcessCanceled,
        DataInvalid,
        UserCanceled,
        SetupError,
        NotFound,
        GameNotFound,
        UnsupportedOperatingSystem,
        CustomError,
        sanitizeFilename,
        getSafe,
        getVortexPath: (name: string) => path.join(state.root, 'vortex-paths', name),
        getNormalizeFunc: async () => (p: string) => path.normalize(p).replace(/\\/g, '/').toLowerCase(),
        opn: async () => undefined,
        pad: (n: number, ch: string, len: number) => String(n).padStart(len, ch),
        walk,
        writeFileAtomic: async (p: string, data: any) => {
            guard('writeFile', [p]);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, data);
        },
        makeQueue: () => (fn: () => unknown) => fn(),
        delay: (ms: number) => new Promise((r) => setTimeout(r, ms)),
        getApplication: () => ({ name: 'Vortex', version: VORTEX_VERSION }),
        getGame: () => undefined,
        apply: noop,
        toBlue: (fn: unknown) => fn,
        makeReactive: (v: unknown) => v,
        actionsToReducerSpec: (defaults: unknown) => ({ defaults, reducers: {} }),
    } as Record<string, unknown>,
    { get: (t, p: string) => (p in t ? t[p] : unsupported(`util.${p}`)) },
);

const selectors: any = new Proxy(
    {
        activeGameId: () => state.current.gameId,
        installPathForGame: () => state.current.stagingPath,
        discoveryByGame: () => ({ path: state.current.gamePath, store: undefined }),
        gameById: () => undefined,
        activeProfile: () => ({ id: 'default', gameId: state.current.gameId, name: 'default', modState: {} }),
        profileById: () => ({ id: 'default', gameId: state.current.gameId, name: 'default', modState: {} }),
        lastActiveProfileForGame: () => 'default',
        modPathsForGame: () => ({ '': state.current.gamePath }),
        currentGame: () => ({ id: state.current.gameId }),
        currentGameDiscovery: () => ({ path: state.current.gamePath }),
    } as Record<string, unknown>,
    { get: (t, p: string) => (p in t ? t[p] : unsupported(`selectors.${p}`)) },
);

const actions: any = new Proxy({}, { get: (_t, type: string) => (...payload: unknown[]) => ({ type, payload }) });

function log(level: string, message: string, meta?: unknown) {
    process.stderr.write(`[vortex-ext ${level}] ${message}${meta === undefined ? '' : ` ${safeJson(meta)}`}\n`);
}

function safeJson(v: unknown): string {
    try {
        return JSON.stringify(v);
    } catch {
        return String(v);
    }
}

class ComponentEx {}
class PureComponentEx {}

class OptionsFilter {
    static EMPTY = '__empty';
    constructor(public options: unknown, public multi: boolean, public raw?: boolean) {}
}

const HealthCheckTrigger = {
    Manual: 'manual',
    Startup: 'startup',
    GameChanged: 'game-changed',
    ProfileChanged: 'profile-changed',
    ModsChanged: 'mods-changed',
    LoginChanged: 'login-changed',
    SettingsChanged: 'settings-changed',
    PluginsChanged: 'plugins-changed',
    LootUpdated: 'loot-updated',
    Scheduled: 'scheduled',
};

const HealthCheckCategory = {
    System: 'system',
    Game: 'game',
    Mods: 'mods',
    Requirements: 'requirements',
    Tools: 'tools',
    Performance: 'performance',
    Legacy: 'legacy',
};

const HealthCheckSeverity = {
    Info: 'info',
    Warning: 'warning',
    Error: 'error',
    Critical: 'critical',
};

const types: any = { HealthCheckTrigger, HealthCheckCategory, HealthCheckSeverity };

const VortexGameId = (id: string) => id;

const api: any = { fs: fsApi, util, selectors, actions, log, types, VortexGameId, ComponentEx, PureComponentEx, OptionsFilter, __esModule: true };
module.exports = new Proxy(api, {
    get: (t, p: string) => (p in t ? t[p] : unsupported(p)),
});
