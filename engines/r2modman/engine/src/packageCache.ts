import * as fs from 'fs';
import * as nodePath from 'path';
import { promisify } from 'util';
import * as zlib from 'zlib';

const gzip = promisify(zlib.gzip);

export const FORMAT = 2;
const GZIP_LEVEL = 3;
const NO_VERSION = '';

export interface Summary {
    full_name: string;
    name: string;
    owner: string;
    package_url: string;
    date_created: string;
    date_updated: string;
    categories: string[];
    rating_score: number;
    is_pinned: boolean;
    is_deprecated: boolean;
    has_nsfw_content: boolean;
    donation_link: string | null;
    total_downloads: number;
    latest_version_number: string;
    latest_description: string;
    latest_icon: string;
}

export interface VersionRecord {
    v: string;
    d: number[];
    s: number;
    n: number;
    z: number;
    c: string;
    i?: string;
    u?: string;
    f?: string;
    m?: string;
}

export interface VersionData {
    strings: string[];
    iconPrefix?: string;
    downloadPrefix?: string;
    versions: Record<string, VersionRecord[]>;
}

export interface ExpandedVersion {
    full_name: string;
    name: string;
    version_number: string;
    uuid4: string;
    dependencies: string[];
    description: string;
    icon: string;
    is_active: boolean;
    downloads: number;
    download_url: string;
    website_url: string;
    file_size: number;
    date_created: string;
}

export interface ExpandedPackage extends Omit<Summary, 'total_downloads' | 'latest_version_number' | 'latest_description' | 'latest_icon'> {
    uuid4: string;
    community: string;
    versions: ExpandedVersion[];
}

function summarize(pkg: any): Summary {
    const versions: any[] = Array.isArray(pkg.versions) ? pkg.versions : [];
    const latest = versions[0];
    return {
        full_name: pkg.full_name,
        name: pkg.name,
        owner: pkg.owner,
        package_url: pkg.package_url,
        date_created: pkg.date_created,
        date_updated: pkg.date_updated,
        categories: pkg.categories,
        rating_score: pkg.rating_score,
        is_pinned: pkg.is_pinned,
        is_deprecated: pkg.is_deprecated,
        has_nsfw_content: pkg.has_nsfw_content,
        donation_link: pkg.donation_link,
        total_downloads: versions.reduce((n, v) => n + (v.downloads || 0), 0),
        latest_version_number: latest ? latest.version_number : NO_VERSION,
        latest_description: latest ? latest.description : '',
        latest_icon: latest ? latest.icon : '',
    };
}

function iconTail(fullName: string, version: string) {
    return `${fullName}-${version}.png`;
}

function downloadTail(owner: string, name: string, version: string) {
    return `${owner}/${name}/${version}/`;
}

export class PackageBuild {
    readonly summaries: Summary[] = [];
    private readonly at = new Map<string, number>();
    private readonly data: VersionData = { strings: [], versions: {} };
    private readonly ids = new Map<string, number>();

    get size() {
        return this.summaries.length;
    }

    private intern(text: string): number {
        let id = this.ids.get(text);
        if (id === undefined) {
            id = this.data.strings.length;
            this.data.strings.push(text);
            this.ids.set(text, id);
        }
        return id;
    }

    private record(pkg: any, v: any): VersionRecord {
        const record: VersionRecord = {
            v: v.version_number,
            d: (v.dependencies || []).map((dep: string) => this.intern(dep)),
            s: this.intern(v.description ?? ''),
            n: v.downloads || 0,
            z: v.file_size || 0,
            c: v.date_created,
        };
        const iconEnd = iconTail(pkg.full_name, v.version_number);
        if (typeof v.icon === 'string' && v.icon.endsWith(iconEnd)) {
            const prefix = v.icon.slice(0, v.icon.length - iconEnd.length);
            this.data.iconPrefix ??= prefix;
            if (prefix !== this.data.iconPrefix) record.i = v.icon;
        } else {
            record.i = v.icon;
        }
        const urlEnd = downloadTail(pkg.owner, pkg.name, v.version_number);
        if (typeof v.download_url === 'string' && v.download_url.endsWith(urlEnd)) {
            const prefix = v.download_url.slice(0, v.download_url.length - urlEnd.length);
            this.data.downloadPrefix ??= prefix;
            if (prefix !== this.data.downloadPrefix) record.u = v.download_url;
        } else {
            record.u = v.download_url;
        }
        if (v.full_name !== `${pkg.full_name}-${v.version_number}`) record.f = v.full_name;
        if (v.name !== pkg.name) record.m = v.name;
        return record;
    }

    add(packages: any[]) {
        for (const pkg of packages) {
            const summary = summarize(pkg);
            const known = this.at.get(summary.full_name);
            if (known === undefined) {
                this.at.set(summary.full_name, this.summaries.length);
                this.summaries.push(summary);
            } else {
                this.summaries[known] = summary;
            }
            this.data.versions[summary.full_name] = (Array.isArray(pkg.versions) ? pkg.versions : []).map((v: any) => this.record(pkg, v));
        }
    }

    versionData(): VersionData {
        return this.data;
    }
}

export function expand(community: string, summary: Summary, data: VersionData): ExpandedPackage {
    const records = data.versions[summary.full_name] ?? [];
    const versions = records.map((r): ExpandedVersion => ({
        full_name: r.f ?? `${summary.full_name}-${r.v}`,
        name: r.m ?? summary.name,
        version_number: r.v,
        uuid4: '',
        dependencies: r.d.map((id) => data.strings[id]!),
        description: data.strings[r.s]!,
        icon: r.i ?? `${data.iconPrefix ?? ''}${iconTail(summary.full_name, r.v)}`,
        is_active: true,
        downloads: r.n,
        download_url: r.u ?? `${data.downloadPrefix ?? ''}${downloadTail(summary.owner, summary.name, r.v)}`,
        website_url: '',
        file_size: r.z,
        date_created: r.c,
    }));
    return {
        full_name: summary.full_name,
        name: summary.name,
        owner: summary.owner,
        package_url: summary.package_url,
        date_created: summary.date_created,
        date_updated: summary.date_updated,
        categories: summary.categories,
        rating_score: summary.rating_score,
        is_pinned: summary.is_pinned,
        is_deprecated: summary.is_deprecated,
        has_nsfw_content: summary.has_nsfw_content,
        donation_link: summary.donation_link,
        uuid4: '',
        community,
        versions,
    };
}

export interface CatalogEntry {
    id: string;
    versions: string[];
    dates?: number[];
}

interface Entry {
    summary: Summary;
    search: string;
    updated: number;
    created: number;
}

const collator = new Intl.Collator();

const ORDERS: Record<string, (a: Entry, b: Entry) => number> = {
    popular: (a, b) => b.summary.total_downloads - a.summary.total_downloads,
    updated: (a, b) => b.updated - a.updated,
    newest: (a, b) => b.created - a.created,
    name: (a, b) => collator.compare(a.summary.name, b.summary.name),
};

export const DEFAULT_ORDER = 'popular';

function timeOf(text: string) {
    return Date.parse(text) || 0;
}

export class Community {
    summaries: Summary[] = [];
    indexHash: string | undefined;
    updated: Date | undefined;
    private byName = new Map<string, Summary>();
    private entries: Entry[] | undefined;
    private ranked = new Map<string, Entry[]>();
    private data: VersionData | undefined;
    private saving: Promise<void> = Promise.resolve();

    readonly name: string;
    private readonly indexFile: string;
    private readonly versionsFile: string;

    constructor(name: string, indexFile: string, versionsFile: string) {
        this.name = name;
        this.indexFile = indexFile;
        this.versionsFile = versionsFile;
    }

    static load(name: string, indexFile: string, versionsFile: string): Community {
        const c = new Community(name, indexFile, versionsFile);
        try {
            const saved = JSON.parse(zlib.gunzipSync(fs.readFileSync(indexFile)).toString('utf8'));
            if (saved.format === FORMAT && fs.existsSync(versionsFile)) {
                c.setSummaries(saved.summaries);
                c.indexHash = saved.indexHash;
                c.updated = saved.updated ? new Date(saved.updated) : undefined;
            }
        } catch {
            c.setSummaries([]);
        }
        return c;
    }

    private setSummaries(summaries: Summary[]) {
        this.summaries = summaries;
        this.byName = new Map(summaries.map((s) => [s.full_name, s]));
        this.entries = undefined;
        this.ranked.clear();
    }

    get size() {
        return this.summaries.length;
    }

    find(fullName: string): Summary | undefined {
        return this.byName.get(fullName);
    }

    versionData(): VersionData {
        if (!this.data) {
            try {
                this.data = JSON.parse(zlib.gunzipSync(fs.readFileSync(this.versionsFile)).toString('utf8'));
            } catch {
                this.data = { strings: [], versions: {} };
            }
        }
        return this.data!;
    }

    expanded(fullName: string): ExpandedPackage | undefined {
        const summary = this.find(fullName);
        return summary ? expand(this.name, summary, this.versionData()) : undefined;
    }

    replace(build: PackageBuild, indexHash: string) {
        this.setSummaries(build.summaries);
        this.data = build.versionData();
        this.indexHash = indexHash;
        this.updated = new Date();
    }

    persist(): Promise<void> {
        this.saving = this.saving.catch(() => undefined).then(() => this.write());
        return this.saving;
    }

    private async write() {
        const written = this.versionData();
        fs.mkdirSync(nodePath.dirname(this.indexFile), { recursive: true });
        const versionsTmp = `${this.versionsFile}.tmp`;
        const indexTmp = `${this.indexFile}.tmp`;
        const saved = { format: FORMAT, indexHash: this.indexHash, updated: this.updated, summaries: this.summaries };
        const [versionsZip, indexZip] = await Promise.all([written, saved].map((content) => gzip(JSON.stringify(content), { level: GZIP_LEVEL })));
        fs.writeFileSync(versionsTmp, versionsZip);
        fs.writeFileSync(indexTmp, indexZip);
        fs.renameSync(versionsTmp, this.versionsFile);
        fs.renameSync(indexTmp, this.indexFile);
        if (this.data === written) this.data = undefined;
    }

    versionsLoaded() {
        return this.data !== undefined;
    }

    private allEntries(): Entry[] {
        this.entries ??= this.summaries
            .filter((s) => s.latest_version_number !== NO_VERSION && !s.is_deprecated)
            .map((summary) => ({
                summary,
                search: `${summary.full_name} ${summary.latest_description}`.toLowerCase(),
                updated: timeOf(summary.date_updated),
                created: timeOf(summary.date_created),
            }));
        return this.entries;
    }

    browse(order: string, query: string, from: number, count: number, category = ''): { items: Summary[]; total: number } {
        const key = ORDERS[order] ? order : DEFAULT_ORDER;
        let ranked = this.ranked.get(key);
        if (!ranked) {
            ranked = [...this.allEntries()].sort(ORDERS[key]!);
            this.ranked.set(key, ranked);
        }
        const cat = category.trim().toLowerCase();
        const byCat = cat ? ranked.filter((e) => (e.summary.categories ?? []).some((c) => c.toLowerCase() === cat)) : ranked;
        const needle = query.trim().toLowerCase();
        const matching = needle ? byCat.filter((e) => e.search.includes(needle)) : byCat;
        return { items: matching.slice(from, from + count).map((e) => e.summary), total: matching.length };
    }

    catalog(): CatalogEntry[] {
        const vd = this.versionData();
        return this.summaries.map((s) => {
            const records = vd.versions[s.full_name] ?? [];
            const entry: CatalogEntry = { id: s.full_name, versions: records.map((r) => r.v) };
            const dates = records.map((r) => Math.floor(Date.parse(r.c) / 1000));
            if (dates.length > 0 && dates.every(Number.isFinite)) entry.dates = dates;
            return entry;
        });
    }
}
