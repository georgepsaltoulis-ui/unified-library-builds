import * as fs from 'fs';
import * as nodePath from 'path';
import PathResolver from '../r2mm/manager/PathResolver';
import GameManager from '../model/game/GameManager';
import Game from '../model/game/Game';
import Profile, { ImmutableProfile } from '../model/Profile';
import ManifestV2 from '../model/ManifestV2';
import ThunderstoreCombo from '../model/ThunderstoreCombo';
import R2Error from '../model/errors/R2Error';
import ProfileModList from '../r2mm/mods/ProfileModList';
import ProfileInstallerProvider from '../providers/ror2/installing/ProfileInstallerProvider';
import ModLinker from '../r2mm/manager/ModLinker';
import GameInstructions from '../r2mm/launching/instructions/GameInstructions';
import GameInstructionParser from '../r2mm/launching/instructions/GameInstructionParser';
import InstallationRules from '../r2mm/installing/InstallationRules';
import { MOD_LOADER_VARIANTS } from '../r2mm/installing/profile_installers/ModLoaderVariantRecord';
import { updateEcosystemReactives, updateLatestEcosystemSchema } from '../r2mm/ecosystem/EcosystemSchema';
import { getFullDependencyList, InstallMode, splitToNameAndVersion } from '../utils/DependencyUtils';
import { installModsToProfile } from '../utils/ProfileUtils';
import { markAsDownloadedFromOnline } from '../utils/DownloadUtils';
import VersionNumber from '../model/VersionNumber';
import * as PackageDb from '../r2mm/manager/PackageDexieStore';
import * as Store from './PackageStore';
import { extractZipSafely, staging, wireProviders } from './providers';
import { getBuffer, getBlob, inOrder, THUNDERSTORE_URL } from './net';
import { knownGames, moddableGames, HostGame } from './games';
import yaml from 'yaml';
import ModFileTracker from '../model/installing/ModFileTracker';
import exclusions from '../../modExclusions.json';

type Emit = (event: string, params: unknown) => void;

export class RpcFailure extends Error {
    constructor(
        public code: number,
        message: string,
        public data?: unknown
    ) {
        super(message);
    }
}

const NOT_FOUND = -32003;
const NETWORK = -32007;
const UNRESOLVED = -32012;
const PAGE_SIZE = 30;
const CHUNKS_AT_ONCE = 6;
const PROFILE_NAME = 'profile';
const EXPORT_FOLDER = 'exports';
const PROFILE_CODE_HEADER = '#r2modman\n';

export interface Scope {
    community: string;
    data_dir: string;
}

const SHARED_CACHE_FOLDER = 'mod-cache';

function sameFolder(a: string, b: string): boolean {
    try {
        return fs.realpathSync(a) === fs.realpathSync(b);
    } catch {
        return false;
    }
}

function moveEntry(from: string, to: string) {
    try {
        fs.renameSync(from, to);
    } catch {
        fs.cpSync(from, to, { recursive: true });
        fs.rmSync(from, { recursive: true, force: true });
    }
}

function mergeFolder(from: string, to: string) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
        const source = nodePath.join(from, name);
        const target = nodePath.join(to, name);
        const kept = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!kept) moveEntry(source, target);
        else if (kept.isDirectory() && fs.lstatSync(source).isDirectory()) mergeFolder(source, target);
    }
}

function r2(e: unknown): Error {
    if (e instanceof R2Error) return new Error(e.message ? `${e.name}: ${e.message}` : e.name);
    return e instanceof Error ? e : new Error(String(e));
}

function ok<T>(v: T | R2Error): T {
    if (v instanceof R2Error) throw r2(v);
    return v;
}

export class Engine {
    constructor(private emit: Emit) {}

    private ready = false;
    private queue: Promise<unknown> = Promise.resolve();

    run<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.queue.then(fn, fn);
        this.queue = next.catch(() => undefined);
        return next;
    }

    log(level: string, message: string) {
        this.emit('log', { level, message });
    }

    async init(p: { root: string }) {
        wireProviders((l, m) => this.log(l, m));
        fs.mkdirSync(p.root, { recursive: true });
        PathResolver.ROOT = p.root;
        PathResolver.APPDATA_DIR = p.root;
        Store.setStoreDirectory(nodePath.join(p.root, 'packages'));
        await updateEcosystemReactives();
        InstallationRules.apply();
        this.ready = true;
        return { games: GameManager.gameList.length };
    }

    private need() {
        if (!this.ready) throw new RpcFailure(-32603, 'engine.init was not called');
    }

    async refreshSchema() {
        this.need();
        try {
            await updateLatestEcosystemSchema();
            InstallationRules.apply();
            return { updated: true };
        } catch (e) {
            await updateEcosystemReactives();
            InstallationRules.apply();
            return { updated: false, error: r2(e).message };
        }
    }

    games(p: { games: HostGame[] }) {
        this.need();
        return moddableGames(p.games);
    }

    knownGames() {
        this.need();
        return knownGames();
    }

    private game(community: string): Game {
        const game = GameManager.findByFolderName(community);
        if (!game) throw new RpcFailure(NOT_FOUND, `r2modman does not know the game "${community}".`);
        return game;
    }

    private scope(s: Scope): { game: Game; profile: ImmutableProfile } {
        this.need();
        const game = this.game(s.community);
        GameManager.activeGame = game;
        PathResolver.MOD_ROOT = nodePath.join(s.data_dir, 'r2');
        fs.mkdirSync(PathResolver.MOD_ROOT, { recursive: true });
        this.shareCache(game);
        new Profile(PROFILE_NAME);
        return { game, profile: Profile.getActiveAsImmutableProfile() };
    }

    private sharedRoot(game: Game): string {
        return nodePath.join(PathResolver.ROOT, SHARED_CACHE_FOLDER, game.internalFolderName);
    }

    private shareCache(game: Game) {
        const shared = nodePath.join(this.sharedRoot(game), 'cache');
        const own = nodePath.join(PathResolver.MOD_ROOT, 'cache');
        fs.mkdirSync(shared, { recursive: true });
        const existing = fs.lstatSync(own, { throwIfNoEntry: false });
        if (existing?.isSymbolicLink()) {
            if (sameFolder(own, shared)) return;
            fs.unlinkSync(own);
        } else if (existing) {
            mergeFolder(own, shared);
            fs.rmSync(own, { recursive: true, force: true });
        }
        try {
            fs.symlinkSync(shared, own, 'junction');
        } catch (e) {
            this.log('warn', `Could not share the mod cache between profiles: ${r2(e).message}`);
            fs.mkdirSync(own, { recursive: true });
        }
    }

    async refreshPackages(p: { community: string }) {
        this.need();
        const game = this.game(p.community);
        const index = await getBlob(this.indexUrl(game)).catch((e) => {
            throw new RpcFailure(NETWORK, `Could not reach Thunderstore: ${r2(e).message}`);
        });
        const chunkUrls = index.content;
        if (!Array.isArray(chunkUrls) || chunkUrls.length === 0 || !chunkUrls.every((u) => typeof u === 'string')) {
            throw new RpcFailure(NETWORK, 'Thunderstore sent an invalid package list.');
        }
        if (await Store.isLatestPackageListIndex(p.community, index.hash)) {
            return { updated: false, count: await Store.getPackageCount(p.community) };
        }
        const excluded = new Set<string>(exclusions.exclusions);
        let done = 0;
        const readChunk = (url: string) =>
            getBlob(url).catch((e) => {
                throw new RpcFailure(NETWORK, `Could not read the Thunderstore package list: ${r2(e).message}`);
            });
        const build = new Store.PackageBuild();
        for await (const blob of inOrder(chunkUrls as string[], CHUNKS_AT_ONCE, readChunk)) {
            const chunk = blob.content;
            if (!Array.isArray(chunk)) throw new RpcFailure(NETWORK, 'Thunderstore sent an invalid package list chunk.');
            build.add(chunk.filter((pkg: any) => pkg && typeof pkg.full_name === 'string' && !excluded.has(pkg.full_name)));
            this.emit('packages.progress', { community: p.community, done: ++done, total: chunkUrls.length });
        }
        Store.replaceCommunity(p.community, build, index.hash);
        return { updated: true, count: build.size };
    }

    private indexUrl(game: Game): string {
        const u = new URL(game.thunderstoreUrl);
        if (process.env.UNIFIED_LIBRARY_THUNDERSTORE_URL) {
            return `${THUNDERSTORE_URL}${u.pathname}`;
        }
        return u.toString();
    }

    private async ensurePackages(community: string) {
        if (!(await Store.hasCompleteList(community)) || (await Store.getPackageCount(community)) === 0) {
            await this.refreshPackages({ community });
        }
    }

    private listing(pkg: Store.Summary) {
        return {
            id: pkg.full_name,
            name: pkg.name.replace(/_/g, ' '),
            author: pkg.owner,
            summary: pkg.latest_description,
            description_html: undefined,
            icon_url: pkg.latest_icon,
            latest_version: pkg.latest_version_number,
            downloads: pkg.total_downloads,
            updated_at: Math.floor(Date.parse(pkg.date_updated) / 1000) || undefined,
            url: pkg.package_url,
            categories: Array.isArray(pkg.categories) ? pkg.categories : [],
        };
    }

    async browse(p: { community: string; query?: string | null; category?: string | null; sort?: string; page?: number }) {
        this.need();
        await this.ensurePackages(p.community);
        const page = p.page || 0;
        const found = Store.browse(p.community, p.sort || 'popular', p.query || '', page * PAGE_SIZE, PAGE_SIZE, p.category || '');
        return { items: found.items.map((pkg) => this.listing(pkg)), has_more: found.total > (page + 1) * PAGE_SIZE, total: found.total };
    }

    async catalog(p: { community: string }) {
        this.need();
        await this.ensurePackages(p.community);
        return Store.catalog(p.community);
    }

    private async packageText(pkg: Store.Summary, kind: 'readme' | 'changelog'): Promise<string | undefined> {
        const url = `${THUNDERSTORE_URL}/api/experimental/package/${pkg.owner}/${pkg.name}/${pkg.latest_version_number}/${kind}/`;
        try {
            const body = JSON.parse((await getBuffer(url, 1)).toString('utf8'));
            return typeof body?.markdown === 'string' && body.markdown.trim() ? body.markdown : undefined;
        } catch {
            return undefined;
        }
    }

    async details(p: { community: string; id: string }) {
        this.need();
        await this.ensurePackages(p.community);
        const pkg = Store.findSummary(p.community, p.id);
        if (!pkg) throw new RpcFailure(NOT_FOUND, `${p.id} is not on Thunderstore for this game.`);
        const versions = Store.expanded(p.community, p.id)?.versions ?? [];
        const [readme, changelog] = await Promise.all([this.packageText(pkg, 'readme'), this.packageText(pkg, 'changelog')]);
        return {
            ...this.listing(pkg),
            readme_markdown: readme,
            changelog_markdown: changelog,
            dependencies: versions[0]?.dependencies ?? [],
            categories: pkg.categories,
            likes: pkg.rating_score,
            versions: versions.map((v) => v.version_number),
        };
    }

    private namedProfile(profile: ImmutableProfile, name: string): ImmutableProfile {
        return Object.assign(Object.create(profile), { getProfileName: () => name });
    }

    async exportProfile(p: Scope & { name: string; format: 'code' | 'file' }) {
        const { profile } = this.scope(p);
        const named = this.namedProfile(profile, p.name);
        const builder = ok(await ProfileModList['createExport'](named));
        const folder = nodePath.join(p.data_dir, EXPORT_FOLDER);
        fs.mkdirSync(folder, { recursive: true });
        const file = nodePath.join(folder, `${p.name.replace(/[^A-Za-z0-9_-]/g, '_')}_${Date.now()}.r2z`);
        await builder.createZip(file);
        if (p.format === 'file') return { file };
        try {
            const zip = fs.readFileSync(file);
            if (zip.length > ProfileModList.MAX_EXPORT_AS_CODE_SIZE) {
                throw new RpcFailure(UNRESOLVED, 'The profile is too large to be exported as a code. Export it to a file instead.');
            }
            const res = await fetch(`${THUNDERSTORE_URL}/api/experimental/legacyprofile/create/`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: PROFILE_CODE_HEADER + zip.toString('base64'),
            });
            if (!res.ok) throw new RpcFailure(NETWORK, `Thunderstore answered ${res.status} to the profile upload.`);
            const body = (await res.json()) as { key?: unknown };
            if (typeof body.key !== 'string' || !body.key) throw new RpcFailure(NETWORK, 'Thunderstore returned no profile code.');
            return { code: body.key };
        } finally {
            fs.rmSync(file, { force: true });
        }
    }

    browseUrl(p: { community: string }) {
        const game = this.game(p.community);
        const slug = new URL(game.thunderstoreUrl).pathname.split('/').filter(Boolean)[1] || '';
        return `${THUNDERSTORE_URL}/c/${slug}/`;
    }

    private loaderNames(game: Game): string[] {
        return (MOD_LOADER_VARIANTS[game.internalFolderName] ?? []).filter((l) => l.loaderType === game.packageLoader).map((l) => l.packageName);
    }

    private loaderDependency(community: string, game: Game, installed: ManifestV2[]): string | undefined {
        const loaders = this.loaderNames(game);
        const names = new Set(installed.map((m) => m.getName().toLowerCase()));
        if (loaders.some((l) => names.has(l.toLowerCase()))) return undefined;
        const pkg = loaders.map((l) => Store.findSummary(community, l)).find((p) => p && p.latest_version_number);
        return pkg ? `${pkg.full_name}-${pkg.latest_version_number}` : undefined;
    }

    private async installedList(profile: ImmutableProfile) {
        return ok(await ProfileModList.getModList(profile));
    }

    async list(s: Scope) {
        const { game, profile } = this.scope(s);
        const mods = await this.installedList(profile);
        const installed = new Set(mods.map((m) => m.getName()));
        const needed = new Set<string>(mods.length > 1 ? this.loaderNames(game) : []);
        for (const m of mods) {
            for (const dep of m.getDependencies()) needed.add(splitToNameAndVersion(dep)[0]);
        }
        return mods.map((m) => {
            const warnings: unknown[] = [];
            const pkg = Store.findSummary(s.community, m.getName());
            const latest = pkg?.latest_version_number;
            if (latest && new VersionNumber(latest).isNewerThan(m.getVersionNumber())) {
                warnings.push({ type: 'outdated', latest });
            }
            for (const dep of m.getDependencies()) {
                const name = splitToNameAndVersion(dep)[0];
                if (!installed.has(name)) warnings.push({ type: 'missing_dependency', name });
            }
            return {
                id: m.getName(),
                name: m.getDisplayName(),
                version: m.getVersionNumber().toString(),
                author: m.getAuthorName() || undefined,
                icon_url: pkg?.latest_icon || undefined,
                url: pkg?.package_url || m.getWebsiteUrl() || undefined,
                enabled: m.isEnabled(),
                dependency: needed.has(m.getName()),
                imported_from: m.getName().startsWith('Local-') ? 'local' : undefined,
                warnings,
                summary: m.getDescription() || pkg?.latest_description || undefined,
                installed_at: m.getInstalledAtTime() > 0 ? Math.floor(m.getInstalledAtTime() / 1000) : undefined,
            };
        });
    }

    async checkUpdates(s: Scope) {
        const { profile } = this.scope(s);
        await this.ensurePackages(s.community);
        const out: { id: string; current: string; latest: string }[] = [];
        for (const m of await this.installedList(profile)) {
            const latest = Store.findSummary(s.community, m.getName())?.latest_version_number;
            if (latest && new VersionNumber(latest).isNewerThan(m.getVersionNumber())) {
                out.push({ id: m.getName(), current: m.getVersionNumber().toString(), latest });
            }
        }
        return out;
    }

    async uninstall(p: Scope & { id: string }) {
        const { profile } = this.scope(p);
        const mod = (await this.installedList(profile)).find((m) => m.getName() === p.id);
        if (!mod) throw new RpcFailure(NOT_FOUND, `${p.id} is not installed in this profile.`);
        ok(await ProfileInstallerProvider.instance.uninstallMod(mod, profile));
        ok(await ProfileModList.removeMod(mod, profile));
        return null;
    }

    async loadOrder(s: Scope) {
        const { profile } = this.scope(s);
        return (await this.installedList(profile)).map((m) => m.getName());
    }

    async setLoadOrder(p: Scope & { order: string[] }) {
        const { profile } = this.scope(p);
        const mods = await this.installedList(profile);
        const rank = new Map(p.order.map((id, i) => [id, i]));
        const unranked = p.order.length;
        const ordered = mods
            .map((m, i) => ({ m, at: rank.get(m.getName()) ?? unranked + i }))
            .sort((a, b) => a.at - b.at)
            .map((x) => x.m);
        return ok(await ProfileModList.saveModList(profile, ordered));
    }

    async setEnabled(p: Scope & { id: string; enabled: boolean }) {
        const { profile } = this.scope(p);
        const mod = (await this.installedList(profile)).find((m) => m.getName() === p.id);
        if (!mod) throw new RpcFailure(NOT_FOUND, `${p.id} is not installed in this profile.`);
        if (p.enabled) {
            ok((await ProfileInstallerProvider.instance.enableMod(mod, profile)) ?? null);
            ok(await ProfileModList.updateMods([mod], profile, (m) => m.enable()));
        } else {
            ok((await ProfileInstallerProvider.instance.disableMod(mod, profile)) ?? null);
            ok(await ProfileModList.updateMods([mod], profile, (m) => m.disable()));
        }
        return null;
    }

    private async download(combo: ThunderstoreCombo, job: (done: number) => void) {
        const dest = nodePath.join(this.sharedRoot(GameManager.activeGame), 'cache', combo.getMod().getFullName(), combo.getVersion().getVersionNumber().toString());
        if (fs.existsSync(nodePath.join(dest, 'manifest.json'))) return;
        const url = combo.getVersion().getDownloadUrl();
        const zip = await getBuffer(url).catch((e) => {
            throw new RpcFailure(NETWORK, `Could not download ${combo.getDependencyString()}: ${r2(e).message}`);
        });
        job(zip.length);
        const unpacking = nodePath.join(this.sharedRoot(GameManager.activeGame), 'unpacking', combo.getDependencyString());
        fs.rmSync(unpacking, { recursive: true, force: true });
        extractZipSafely(zip, unpacking);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.mkdirSync(nodePath.dirname(dest), { recursive: true });
        fs.renameSync(unpacking, dest);
        await markAsDownloadedFromOnline(combo);
    }

    private parseUrl(url: string): string {
        const m =
            /^(?:https?:\/\/[^/]*thunderstore\.io)?\/?package\/download\/([^/]+)\/([^/]+)\/([^/]+)\/?$/.exec(url) ||
            /^ror2mm:\/\/v1\/install\/(?:[a-zA-Z0-9]+\.)?thunderstore\.io\/([^/]+)\/([^/]+)\/([^/]+)\/?$/.exec(url);
        if (!m) throw new RpcFailure(UNRESOLVED, 'This is not a Thunderstore download link.');
        return `${m[1]}-${m[2]}-${m[3]}`;
    }

    async install(p: Scope & { source: any }, progress: (done: number, total: number) => void) {
        const { game, profile } = this.scope(p);
        const src = p.source;
        if (src.type === 'local') return this.installLocal(p, src.path, game, profile);
        await this.ensurePackages(p.community);
        let dep: string;
        if (src.type === 'url') {
            dep = this.parseUrl(src.url);
        } else {
            const pkg = Store.findSummary(p.community, src.id);
            if (!pkg) throw new RpcFailure(UNRESOLVED, `${src.id} was not found on Thunderstore for this game.`);
            dep = `${src.id}-${src.version || pkg.latest_version_number}`;
        }
        const installed = await this.installedList(profile);
        const loader = this.loaderDependency(p.community, game, installed);
        const wanted = await PackageDb.getCombosByDependencyStrings(game, loader ? [dep, loader] : [dep]);
        if (!wanted.some((c) => c.getDependencyString() === dep)) throw new RpcFailure(UNRESOLVED, `${dep} was not found on Thunderstore for this game.`);
        const combos = await getFullDependencyList(wanted, game, installed, InstallMode.INSTALL_SPECIFIC);
        const missing = combos.length;
        let done = 0;
        for (const combo of combos) {
            await this.download(combo, () => progress(++done, missing * 2));
        }
        await installModsToProfile(combos, profile, undefined, (_s, _n, pct) => progress(missing + Math.floor(((pct ?? 0) / 100) * missing), missing * 2));
        progress(missing * 2, missing * 2);
        return null;
    }

    private async installLocal(p: Scope, path: string, game: Game, profile: ImmutableProfile) {
        if (!fs.existsSync(path) || !fs.statSync(path).isFile() || !path.toLowerCase().endsWith('.zip')) {
            throw new RpcFailure(-32602, 'Only .zip files can be added as local mods for now.');
        }
        const { default: LocalModInstallerProvider } = await import('../providers/ror2/installing/LocalModInstallerProvider');
        const base = nodePath.basename(path, nodePath.extname(path)).replace(/[^A-Za-z0-9_.]/g, '_');
        const manifest = new ManifestV2().makeSafeFromPartial({
            AuthorName: 'Local',
            name: base,
            Name: `Local-${base}`,
            DisplayName: base,
            Version: '1.0.0',
            Dependencies: [],
        });
        ok(manifest as any);
        await LocalModInstallerProvider.instance.extractToCacheWithManifestData(profile, path, manifest as ManifestV2);
        void game;
        return null;
    }

    async update(p: Scope & { mods: string[] }, progress: (done: number, total: number) => void) {
        const { game, profile } = this.scope(p);
        await this.refreshPackages({ community: p.community });
        const installed = await this.installedList(profile);
        const chosen = installed.filter((m) => p.mods.length === 0 || p.mods.includes(m.getName()));
        const latest: string[] = [];
        for (const m of chosen) {
            const v = Store.findSummary(p.community, m.getName())?.latest_version_number;
            if (v && new VersionNumber(v).isNewerThan(m.getVersionNumber())) latest.push(`${m.getName()}-${v}`);
        }
        if (latest.length === 0) return null;
        const wanted = await PackageDb.getCombosByDependencyStrings(game, latest);
        const combos = await getFullDependencyList(wanted, game, installed, InstallMode.UPDATE_ALL);
        let done = 0;
        for (const combo of combos) await this.download(combo, () => progress(++done, combos.length * 2));
        await installModsToProfile(combos, profile);
        progress(combos.length * 2, combos.length * 2);
        return null;
    }

    moveState(p: Scope & { from: string; to: string }) {
        const { profile } = this.scope(p);
        const folder = profile.joinToProfilePath('_state');
        const moved = (path: string) => {
            const inside = nodePath.relative(p.from, path);
            const isInside = inside !== '' && !inside.startsWith('..') && !nodePath.isAbsolute(inside);
            return isInside ? nodePath.join(p.to, inside) : path;
        };
        for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
            if (!name.endsWith('-state.yml')) continue;
            const file = nodePath.join(folder, name);
            const state = yaml.parse(fs.readFileSync(file, 'utf8')) as ModFileTracker;
            const files = state.files.map(([source, target]) => [moved(source), target] as [string, string]);
            fs.writeFileSync(file, yaml.stringify({ ...state, files }));
        }
        return null;
    }

    async stage(p: Scope & { staging_dir: string }) {
        const { game, profile } = this.scope(p);
        fs.rmSync(p.staging_dir, { recursive: true, force: true });
        fs.mkdirSync(p.staging_dir, { recursive: true });
        staging.dir = p.staging_dir;
        ok(await ModLinker.link(profile, game));
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = nodePath.join(dir, e.name);
                if (e.isDirectory()) walk(full);
                else if (e.isFile()) files.push(nodePath.relative(p.staging_dir, full).split(nodePath.sep).join('/'));
            }
        };
        walk(p.staging_dir);
        return { files: files.sort() };
    }

    async launchArgs(s: Scope) {
        const { game } = this.scope(s);
        const profile = Profile.getActiveProfile();
        const instructions = await GameInstructions.getInstructionsForGame(game, profile);
        const args = ok(await GameInstructionParser.parseList(instructions.moddedParameterList, game, profile));
        return { args };
    }
}
