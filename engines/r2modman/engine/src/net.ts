import * as zlib from 'zlib';
import * as crypto from 'crypto';

export const USER_AGENT = 'unified-library-r2modman/1';

export const THUNDERSTORE_URL = (process.env.UNIFIED_LIBRARY_THUNDERSTORE_URL || 'https://thunderstore.io').replace(/\/+$/, '');

const STALL_MS = Number(process.env.UNIFIED_LIBRARY_NET_STALL_MS) || 30_000;

async function fetchUnlessStalled(url: string): Promise<Buffer> {
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const stillMoving = () => {
        clearTimeout(timer);
        timer = setTimeout(() => abort.abort(), STALL_MS);
    };
    stillMoving();
    try {
        const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow', signal: abort.signal });
        if (!res.ok) throw new Error(`${url} answered ${res.status}`);
        const chunks: Buffer[] = [];
        const reader = res.body?.getReader();
        for (;;) {
            stillMoving();
            const next = await reader?.read();
            if (!next || next.done) break;
            chunks.push(Buffer.from(next.value));
        }
        return Buffer.concat(chunks);
    } finally {
        clearTimeout(timer);
    }
}

export async function getBuffer(url: string, attempts = 3): Promise<Buffer> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
        try {
            return await fetchUnlessStalled(url);
        } catch (e) {
            last = e;
            await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        }
    }
    throw last instanceof Error ? last : new Error(String(last));
}

export function parseBlob(body: Buffer): { content: unknown; hash: string } {
    const raw = body.length > 2 && body[0] === 0x1f && body[1] === 0x8b ? zlib.gunzipSync(body) : body;
    return {
        content: JSON.parse(raw.toString('utf8')),
        hash: crypto.createHash('sha256').update(raw).digest('hex'),
    };
}

export async function getBlob(url: string) {
    return parseBlob(await getBuffer(url));
}

export async function* inOrder<T, R>(items: T[], atOnce: number, read: (item: T) => Promise<R>): AsyncGenerator<R> {
    const waiting = [...items];
    const running: Promise<R>[] = [];
    const startMore = () => {
        while (running.length < atOnce && waiting.length > 0) {
            const job = read(waiting.shift()!);
            job.catch(() => undefined);
            running.push(job);
        }
    };
    startMore();
    while (running.length > 0) {
        const result = await running.shift()!;
        startMore();
        yield result;
    }
}
