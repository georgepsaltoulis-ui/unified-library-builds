import * as readline from 'readline';
import { Engine, RpcFailure } from './engine';

const write = (msg: unknown) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const engine = new Engine();


for (const level of ['log', 'info', 'warn', 'debug'] as const) {
    console[level] = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(' ')}\n`);
}

type Handler = (params: any, progress: (done: number, total: number) => void) => Promise<unknown> | unknown;

const handlers: Record<string, Handler> = {
    init: (p) => engine.init(p),
    games: () => engine.gamesList(),
    mod_path: (p) => engine.modPath(p),
    install: (p) => engine.install(p),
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
    void Promise.allSettled([...pending]).then(() => process.exit(0));
});
