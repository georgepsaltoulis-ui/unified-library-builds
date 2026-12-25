import * as fs from 'fs';
import * as nodePath from 'path';
import Game from '../model/game/Game';
import ThunderstoreCombo from '../model/ThunderstoreCombo';
import ThunderstoreMod from '../model/ThunderstoreMod';
import ThunderstoreVersion from '../model/ThunderstoreVersion';
import { splitToNameAndVersion } from '../utils/DependencyUtils';
import { Community, PackageBuild, type Summary } from './packageCache';

export { PackageBuild, type Summary };

const communities = new Map<string, Community>();
const saves = new Set<Promise<void>>();
let storeDir = '';

export function setStoreDirectory(dir: string) {
    storeDir = dir;
    communities.clear();
}

function fileBase(community: string) {
    return nodePath.join(storeDir, community.replace(/[^A-Za-z0-9._-]/g, '_'));
}

function load(community: string): Community {
    let c = communities.get(community);
    if (c) return c;
    const base = fileBase(community);
    fs.rmSync(`${base}.json`, { force: true });
    c = Community.load(community, `${base}.index.gz`, `${base}.versions.gz`);
    communities.set(community, c);
    return c;
}

export function findSummary(community: string, fullName: string): Summary | undefined {
    return load(community).find(fullName);
}

export function expanded(community: string, fullName: string) {
    return load(community).expanded(fullName);
}

export function browse(community: string, order: string, query: string, from: number, count: number, category = '') {
    return load(community).browse(order, query, from, count, category);
}

export function catalog(community: string) {
    return load(community).catalog();
}

export function replaceCommunity(community: string, build: PackageBuild, indexHash: string) {
    const c = load(community);
    c.replace(build, indexHash);
    const save = c
        .persist()
        .catch((e) => console.error(`The mod list of ${community} could not be saved: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => saves.delete(save));
    saves.add(save);
}

export function savesFinished() {
    return Promise.all(saves);
}

export async function getPackageCount(community: string) {
    return load(community).size;
}

export async function getCombosByDependencyStrings(
    game: Game,
    dependencyStrings: string[],
    useLatestVersion = false
): Promise<ThunderstoreCombo[]> {
    const community = game.internalFolderName;
    const out: ThunderstoreCombo[] = [];
    for (const dep of dependencyStrings) {
        const [name, version] = splitToNameAndVersion(dep);
        const pkg = load(community).expanded(name);
        if (!pkg) continue;
        const rawVersion = useLatestVersion ? pkg.versions[0] : pkg.versions.find((v) => v.version_number === version);
        if (!rawVersion) continue;
        const combo = new ThunderstoreCombo();
        combo.setMod(ThunderstoreMod.parseFromThunderstoreData(pkg));
        combo.setVersion(ThunderstoreVersion.parseFromThunderstoreData(rawVersion));
        out.push(combo);
    }
    return out;
}

export async function getLastPackageListUpdateTime(community: string) {
    return load(community).updated;
}

export async function hasCompleteList(community: string): Promise<boolean> {
    return load(community).indexHash !== undefined;
}

export async function isLatestPackageListIndex(community: string, hash: string) {
    return load(community).indexHash === hash;
}
