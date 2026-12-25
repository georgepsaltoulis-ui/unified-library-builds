import * as fs from 'fs';
import * as path from 'path';
import { fomodInstallers } from './fomod';
import { state } from './state';
import { Ask, Installer, Instruction, RegisteredGame, RegisteredModType, RpcFailure, StepAnswer } from './types';

export { RpcFailure };

const log = (m: string) => process.stderr.write(`[vortex-engine] ${m}\n`);

function noopProxy(): any {
    const fn: any = () => noopProxy();
    return new Proxy(fn, { get: (_t, p) => (p === Symbol.toPrimitive ? () => '' : noopProxy()), apply: () => noopProxy() });
}

export function insideGame(gamePath: string, p: string): string | null {
    const abs = path.isAbsolute(p) ? p : path.join(gamePath, p);
    const rel = path.relative(gamePath, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).filter((s) => s && s !== '.').join('/');
}

function walkFiles(dir: string, base = ''): string[] {
    const out: string[] = [];
    for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
        const rel = base ? path.join(base, e.name) : e.name;
        if (e.isDirectory()) {
            out.push(rel + path.sep, ...walkFiles(dir, rel));
        } else if (e.isFile()) {
            out.push(rel);
        }
    }
    return out;
}

const fallbackInstaller: Installer = {
    id: 'fallback',
    priority: 1000,
    builtin: true,
    test: async () => ({ supported: true, requiredFiles: [] }),
    install: async (files) => ({
        instructions: files.filter((f) => !f.endsWith(path.sep) && !f.endsWith('/')).map((f) => ({ type: 'copy', source: f, destination: f })),
    }),
};

export class Engine {
    private extDir = '';
    private games = new Map<string, RegisteredGame>();
    private installers: Installer[] = [];
    private modTypes: RegisteredModType[] = [];
    private loaded = false;
    private failed: Array<{ folder: string; error: string }> = [];
    private queue: Promise<unknown> = Promise.resolve();
    private ask: Ask | undefined;

    run<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.queue.then(fn, fn);
        this.queue = next.catch(() => undefined);
        return next;
    }

    init(p: { root: string; extensions?: string }) {
        state.root = p.root;
        fs.mkdirSync(p.root, { recursive: true });
        this.extDir = p.extensions ?? path.join(__dirname, 'extensions');
        this.loaded = false;
        this.games.clear();
        this.installers = [];
        this.modTypes = [];
        return { extensions: fs.existsSync(this.extDir) ? fs.readdirSync(this.extDir).filter((f) => f.endsWith('.cjs')).length : 0 };
    }

    private load() {
        if (this.loaded) return;
        if (!fs.existsSync(this.extDir)) {
            throw new RpcFailure(-32003, `The Vortex game extensions were not found at ${this.extDir}. Reinstall Unified Library to repair it.`);
        }
        this.loaded = true;
        const fomod = fomodInstallers(() => undefined, () => this.ask);
        this.installers.push(...fomod, fallbackInstaller);
        for (const file of fs.readdirSync(this.extDir).filter((f) => f.endsWith('.cjs')).sort()) {
            const folder = file.slice(0, -4);
            try {
                const mod = require(path.join(this.extDir, file));
                const init = mod?.default ?? mod;
                if (typeof init !== 'function') throw new Error('no default export');
                init(this.context(folder));
            } catch (e) {
                this.failed.push({ folder, error: String(e instanceof Error ? e.message : e) });
                log(`extension ${folder} did not load: ${this.failed[this.failed.length - 1].error}`);
            }
        }
        this.installers.sort((a, b) => a.priority - b.priority);
    }

    private context(folder: string): any {
        const self = this;
        const base: any = {
            registerGame(def: any) {
                self.games.set(def.id, { folder, def, stub: false });
            },
            registerGameStub(def: any) {
                if (!self.games.has(def.id)) self.games.set(def.id, { folder, def, stub: true });
            },
            registerInstaller(id: string, priority: number, test: Installer['test'], install: Installer['install']) {
                self.installers.push({ id, priority, test, install, folder });
            },
            registerModType(id: string, priority: number, isSupported: any, getPath: any) {
                self.modTypes.push({ id, priority, isSupported, getPath });
            },
            requireVersion: () => true,
            requireExtension: noop,
            once: noop,
            onceMain: noop,
            api: this.fakeApi(),
        };
        return new Proxy(base, {
            get(t, p) {
                if (p in t) return t[p];
                if (p === 'optional') return noopProxy();
                if (typeof p === 'string' && p.startsWith('register')) return noop;
                return undefined;
            },
        });
    }

    private fakeApi(): any {
        const fakeState = () => ({
            settings: { gameMode: { discovered: {} }, mods: { installPath: {} }, interface: { language: 'en' } },
            persistent: { mods: {}, profiles: {}, gameMode: { known: [] } },
            session: { base: { activeProfileId: 'default' } },
        });
        return new Proxy(
            {
                getState: fakeState,
                store: { getState: fakeState, dispatch: noop },
                sendNotification: (n: any) => log(`notification: ${n?.message ?? ''}`),
                showErrorNotification: (m: string) => log(`error notification: ${m}`),
                translate: (s: string) => s,
                events: { on: noop, emit: noop },
                ext: {},
                onStateChange: noop,
                getPath: (n: string) => path.join(state.root, 'vortex-paths', n),
            } as Record<string, unknown>,
            { get: (t, p: string) => (p in t ? t[p] : noop) },
        );
    }

    private gameDef(gameId: string): RegisteredGame {
        this.load();
        const g = this.games.get(gameId);
        if (!g) throw new RpcFailure(-32602, `Vortex has no support for the game "${gameId}".`);
        return g;
    }

    private tryCall<T>(fn: () => T): T | undefined {
        try {
            return fn();
        } catch {
            return undefined;
        }
    }

    gamesList() {
        this.load();
        return {
            failed: this.failed,
            games: [...this.games.values()]
                .filter((g) => !g.stub)
                .map(({ def, folder }) => {
                    const ids = (store: string): string[] =>
                        (def.queryArgs?.[store] ?? []).map((a: any) => (a.id ?? a.name ?? a.appId ?? '').toString()).filter(Boolean);
                    const steam = new Set<string>([...ids('steam'), String(def.details?.steamAppId ?? ''), String(def.environment?.SteamAPPId ?? '')].filter(Boolean));
                    const exe = this.tryCall(() => def.executable?.());
                    return {
                        id: def.id as string,
                        name: (def.name ?? def.id) as string,
                        folder,
                        steam_app_ids: [...steam],
                        epic_ids: ids('epic'),
                        gog_ids: ids('gog'),
                        executable: typeof exe === 'string' ? exe : null,
                        required_files: Array.isArray(def.requiredFiles) ? def.requiredFiles.filter((f: unknown) => typeof f === 'string') : [],
                        merge_mods: def.mergeMods !== false,
                    };
                }),
        };
    }

    modPath(p: { gameId: string; gamePath: string }) {
        const g = this.gameDef(p.gameId);
        state.current = { gameId: p.gameId, gamePath: p.gamePath, stagingPath: '' };
        const raw = g.def.queryModPath ? g.def.queryModPath(p.gamePath) : '.';
        const rel = typeof raw === 'string' ? insideGame(p.gamePath, raw) : null;
        if (rel === null) {
            throw new RpcFailure(-32003, `${g.def.name ?? p.gameId} keeps its mods outside the game folder, which unified-library does not support yet.`);
        }
        return { mod_path: rel };
    }

    async install(p: {
        gameId: string;
        gamePath: string;
        extracted: string;
        stagingPath?: string;
        choices?: unknown;
        archivePath?: string;
        interactive?: boolean;
        answers?: StepAnswer[];
    }) {
        const g = this.gameDef(p.gameId);
        this.ask = { interactive: p.interactive === true, answers: Array.isArray(p.answers) ? p.answers : [] };
        state.current = { gameId: p.gameId, gamePath: p.gamePath, stagingPath: p.stagingPath ?? p.extracted };
        const files = walkFiles(p.extracted);
        const details = { hasXmlConfigXML: files.some((f) => f.replace(/\\/g, '/').toLowerCase() === 'fomod/moduleconfig.xml') };
        let chosen: Installer | undefined;
        let fomodError: string | undefined;
        const candidates = this.installers.filter((i) => i.builtin || i.folder === g.folder);
        for (const inst of candidates) {
            try {
                if (process.env.VORTEX_ENGINE_TRACE) log(`testing ${inst.id} (${inst.priority})`);
                const r = await withTimeout(inst.test(files, p.gameId, p.archivePath, details), `installer ${inst.id}`);
                if (r?.supported) {
                    chosen = inst;
                    break;
                }
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                log(`installer ${inst.id} test failed: ${msg}`);
                if (inst.id.toLowerCase().includes('fomod')) fomodError ??= msg;
            }
        }
        if (!chosen && details.hasXmlConfigXML && fomodError) {
            throw new RpcFailure(-32008, `This mod's FOMOD installer failed to load (${fomodError}).`);
        }
        chosen ??= fallbackInstaller;
        let result;
        try {
            result = await chosen.install(files, p.extracted, p.gameId, () => undefined, p.choices, true, p.archivePath, details);
        } finally {
            this.ask = undefined;
        }
        const instructions = (result.instructions ?? []).map(serialise);
        const modTypeId = instructions.find((i) => i.type === 'setmodtype')?.value as string | undefined;
        let modPath = this.modPath({ gameId: p.gameId, gamePath: p.gamePath }).mod_path;
        if (modTypeId) {
            const mt = this.modTypes.find((m) => m.id === modTypeId);
            if (mt) {
                const raw = mt.getPath({ ...g.def, path: p.gamePath });
                const rel = typeof raw === 'string' ? insideGame(p.gamePath, raw) : null;
                if (rel === null) {
                    throw new RpcFailure(-32003, `This mod is of a kind (${modTypeId}) that goes outside the game folder, which unified-library does not support.`);
                }
                modPath = rel;
            }
        }
        return { installer: chosen.id, mod_type: modTypeId ?? null, mod_path: modPath, instructions };
    }
}

function withTimeout<T>(p: Promise<T>, what: string, ms = 20000): Promise<T> {
    let timer: NodeJS.Timeout;
    const t = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`${what} took too long`)), ms)));
    return Promise.race([Promise.resolve(p), t]).finally(() => clearTimeout(timer));
}

function noop() {
    return undefined;
}

function serialise(i: Instruction) {
    const { data, ...rest } = i;
    return { ...rest, data_base64: data ? Buffer.from(data).toString('base64') : undefined };
}
