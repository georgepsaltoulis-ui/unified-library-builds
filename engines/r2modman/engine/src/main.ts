import * as readline from 'readline';
import { Engine, RpcFailure } from './engine';
import { savesFinished } from './PackageStore';

const write = (msg: unknown) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const engine = new Engine((event, params) => write({ event, params }));

for (const level of ['log', 'info', 'warn', 'debug'] as const) {
    console[level] = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(' ')}\n`);
}

type Handler = (params: any, progress: (done: number, total: number) => void) => Promise<unknown> | unknown;

const handlers: Record<string, Handler> = {
    init: (p) => engine.init(p),
    refresh_schema: () => engine.refreshSchema(),
    refresh_packages: (p) => engine.refreshPackages(p),
    games: (p) => engine.games(p),
    known_games: () => engine.knownGames(),
    browse: (p) => engine.browse(p),
    catalog: (p) => engine.catalog(p),
    details: (p) => engine.details(p),
    browse_url: (p) => engine.browseUrl(p),
    list: (p) => engine.list(p),
    check_updates: (p) => engine.checkUpdates(p),
    install: (p, progress) => engine.install(p, progress),
    update: (p, progress) => engine.update(p, progress),
    uninstall: (p) => engine.uninstall(p),
    set_enabled: (p) => engine.setEnabled(p),
    load_order: (p) => engine.loadOrder(p),
    set_load_order: (p) => engine.setLoadOrder(p),
    move_state: (p) => engine.moveState(p),
    stage: (p) => engine.stage(p),
    launch_args: (p) => engine.launchArgs(p),
    export_profile: (p) => engine.exportProfile(p),
};

const rl = readline.createInterface({ input: process.stdin });
const pending = new Set<Promise<unknown>>();

rl.on('line', (line) => {
    if (!line.trim()) return;
    let req: { id: number; method: string; params?: any };
    try {
        req = JSON.parse(line);
    } catch {
        return;
    }
    const job = engine
        .run(async () => {
            const handler = handlers[req.method];
            if (!handler) throw new RpcFailure(-32601, `Unknown method ${req.method}`);
            return handler(req.params ?? {}, (done, total) => write({ event: 'progress', params: { id: req.id, done, total } }));
        })
        .then(
            (result) => write({ id: req.id, result: result ?? null }),
            (e) => {
                const code = e instanceof RpcFailure ? e.code : -32603;
                const message = e instanceof Error ? e.message : String(e);
                write({ id: req.id, error: { code, message, data: e instanceof RpcFailure ? e.data : undefined } });
            }
        );
    pending.add(job);
    void job.finally(() => pending.delete(job));
});

rl.on('close', () => {
    void Promise.allSettled([...pending]).then(savesFinished).then(() => process.exit(0));
});
