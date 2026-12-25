import * as fs from 'fs';
import * as nodePath from 'path';
import GameManager from '../model/game/GameManager';
import Game from '../model/game/Game';
import { GameInstanceType, Platform } from '../model/schema/ThunderstoreSchema';

export interface HostGame {
    key: { source: string; account?: string | null; game: string };
    title: string;
    install_dir: string;
    steam_app_id?: number | null;
    manager_game?: string | null;
}

export interface Moddable {
    key: HostGame['key'];
    manager_game: string;
    warning?: string | null;
}

function steamIds(game: Game): string[] {
    return game.storePlatformMetadata
        .filter((p) => (p.storePlatform === Platform.STEAM || p.storePlatform === Platform.STEAM_DIRECT) && p.storeIdentifier)
        .map((p) => String(p.storeIdentifier));
}

function epicIds(game: Game): string[] {
    return game.storePlatformMetadata
        .filter((p) => p.storePlatform === Platform.EPIC_GAMES_STORE && p.storeIdentifier)
        .map((p) => String(p.storeIdentifier));
}

function hasExe(dir: string, game: Game): boolean {
    return game.exeName.some((exe) => {
        try {
            return fs.statSync(nodePath.join(dir, exe)).isFile();
        } catch {
            return false;
        }
    });
}

export function knownGames(candidates: Game[] = GameManager.gameList): { id: string; name: string }[] {
    return candidates
        .filter((g) => g.instanceType !== GameInstanceType.SERVER)
        .map((g) => ({ id: g.internalFolderName, name: g.displayName }));
}

export function matchGame(host: HostGame, candidates: Game[]): Game | undefined {
    const pool = candidates.filter((g) => g.instanceType !== GameInstanceType.SERVER);
    if (host.manager_game) {
        const hit = pool.find((g) => g.internalFolderName === host.manager_game);
        if (hit) return hit;
    }
    if (host.steam_app_id) {
        const hit = pool.find((g) => steamIds(g).includes(String(host.steam_app_id)));
        if (hit) return hit;
    }
    if (host.key.source === 'epic') {
        const hit = pool.find((g) => epicIds(g).includes(host.key.game));
        if (hit) return hit;
    }
    const dir = host.install_dir;
    let isDir = false;
    try {
        isDir = fs.statSync(dir).isDirectory();
    } catch {
    }
    if (isDir) {
        const folder = nodePath.basename(dir);
        return pool.find((g) => g.steamFolderName === folder && hasExe(dir, g));
    }
    return undefined;
}

export function moddableGames(hosts: HostGame[], candidates: Game[] = GameManager.gameList): Moddable[] {
    const out: Moddable[] = [];
    for (const host of hosts) {
        const game = matchGame(host, candidates);
        if (game) out.push({ key: host.key, manager_game: game.internalFolderName });
    }
    return out;
}
