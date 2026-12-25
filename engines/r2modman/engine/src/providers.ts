import * as fs from 'fs';
import * as nodePath from 'path';
import AdmZip from 'adm-zip';
import FsProvider from '../providers/generic/file/FsProvider';
import NodeFs from '../providers/generic/file/NodeFs';
import ZipProvider from '../providers/generic/zip/ZipProvider';
import ZipBuilder from '../providers/generic/zip/ZipBuilder';
import ZipEntryInterface from '../providers/generic/zip/ZipEntryInterface';
import ProfileProvider from '../providers/ror2/model_implementation/ProfileProvider';
import ProfileInstallerProvider from '../providers/ror2/installing/ProfileInstallerProvider';
import LocalModInstallerProvider from '../providers/ror2/installing/LocalModInstallerProvider';
import ConflictManagementProvider from '../providers/generic/installing/ConflictManagementProvider';
import ConflictManagementProviderImpl from '../r2mm/installing/ConflictManagementProviderImpl';
import LoggerProvider, { LogSeverity } from '../providers/ror2/logging/LoggerProvider';
import InteractionProvider from '../providers/ror2/system/InteractionProvider';
import LinkProvider from '../providers/components/LinkProvider';
import GameDirectoryResolverProvider from '../providers/ror2/game/GameDirectoryResolverProvider';
import GenericProfileInstaller from '../r2mm/installing/profile_installers/GenericProfileInstaller';
import LocalModInstaller from '../r2mm/installing/LocalModInstaller';
import { providePathImplementation } from '../providers/node/path/path';
import { provideGameImageImplementation } from '../providers/generic/image/GameImageProvider';
import { provideAppWindowImplementation } from '../providers/node/app/app_window';
import { provideBufferImplementation } from '../providers/node/buffer/buffer';
import R2Error from '../model/errors/R2Error';
import Game from '../model/game/Game';

export type Log = (level: string, message: string) => void;

export function safeJoin(root: string, entryName: string): string {
    const target = nodePath.resolve(root, entryName);
    const rel = nodePath.relative(nodePath.resolve(root), target);
    if (rel === '..' || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel)) {
        throw new Error(`Archive entry "${entryName}" leaves the target folder`);
    }
    return target;
}

function openZip(zip: string | Buffer): AdmZip {
    return new AdmZip(zip as any);
}

export function extractZipSafely(zip: string | Buffer, outputFolder: string) {
    const archive = openZip(zip);
    fs.mkdirSync(outputFolder, { recursive: true });
    for (const entry of archive.getEntries()) {
        const target = safeJoin(outputFolder, entry.entryName);
        if (entry.isDirectory) {
            fs.mkdirSync(target, { recursive: true });
        } else {
            fs.mkdirSync(nodePath.dirname(target), { recursive: true });
            fs.writeFileSync(target, entry.getData());
        }
    }
}

class NodeZipBuilder extends ZipBuilder {
    private readonly zip = new AdmZip();
    async addBuffer(fileName: string, contents: Buffer): Promise<void> {
        this.zip.addFile(fileName, contents);
    }
    async addFolder(zippedFolderName: string, folderName: string): Promise<void> {
        this.zip.addLocalFolder(folderName, zippedFolderName);
    }
    async createZip(outputPath: string): Promise<void> {
        await this.zip.writeZipPromise(outputPath);
    }
}

class NodeZipProvider extends ZipProvider {
    async extractAllTo(zip: string | Buffer, outputFolder: string): Promise<void> {
        extractZipSafely(zip, outputFolder);
    }
    async readFile(zip: string | Buffer, file: string): Promise<Buffer | null> {
        return openZip(zip).readFile(file);
    }
    async getEntries(zip: string | Buffer): Promise<ZipEntryInterface[]> {
        return openZip(zip).getEntries().map((e) => ({ entryName: e.entryName, isDirectory: e.isDirectory })) as any;
    }
    async extractEntryTo(zip: string | Buffer, target: string, outputPath: string): Promise<void> {
        const entry = openZip(zip).getEntry(target);
        if (!entry || entry.isDirectory) return;
        const dest = safeJoin(outputPath, entry.entryName);
        fs.mkdirSync(nodePath.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.getData());
    }
    zipBuilder(): ZipBuilder {
        return new NodeZipBuilder();
    }
}

export class StagingResolver extends GameDirectoryResolverProvider {
    constructor(public dir: string) {
        super();
    }
    async getSteamDirectory(): Promise<string | R2Error> {
        return this.dir;
    }
    async getDirectory(_game: Game): Promise<string | R2Error> {
        return this.dir;
    }
}

export const staging = new StagingResolver('');

function insideStaging(target: string): boolean {
    if (!staging.dir) return false;
    const rel = nodePath.relative(nodePath.resolve(staging.dir), nodePath.resolve(target));
    return rel !== '' && !rel.startsWith('..') && !nodePath.isAbsolute(rel);
}

class StagingAwareFs extends NodeFs {
    async copyFile(from: string, to: string): Promise<void> {
        if (insideStaging(to)) fs.mkdirSync(nodePath.dirname(to), { recursive: true });
        return super.copyFile(from, to);
    }
}

export function wireProviders(log: Log) {
    const nodeFs = new StagingAwareFs();
    FsProvider.provide(() => nodeFs);
    ZipProvider.provide(() => new NodeZipProvider());
    ProfileProvider.provide(
        () =>
            new (class extends ProfileProvider {
                ensureProfileDirectory(directory: string, profile: string): void {
                    fs.mkdirSync(nodePath.join(directory, profile), { recursive: true });
                }
            })()
    );
    ProfileInstallerProvider.provide(() => new GenericProfileInstaller());
    LocalModInstallerProvider.provide(() => new LocalModInstaller());
    ConflictManagementProvider.provide(() => new ConflictManagementProviderImpl());
    GameDirectoryResolverProvider.provide(() => staging);
    LoggerProvider.provide(
        () =>
            new (class extends LoggerProvider {
                Log(severity: LogSeverity, message: string) {
                    log(severity === LogSeverity.ERROR || severity === LogSeverity.BREAKING ? 'error' : 'info', message);
                }
                Write() {}
            })()
    );
    provideGameImageImplementation(() => ({
        init: async () => undefined,
        placeholderUrl: '',
        resolve: async (iconUrl) => iconUrl,
        prefetchAll: async () => undefined,
    }));
    InteractionProvider.provide(
        () =>
            new (class extends InteractionProvider {
                async selectFile() {
                    return [];
                }
                async selectFolder() {
                    return [];
                }
                restartApp() {}
                hookModInstallProtocol() {}
                copyToClipboard() {}
                async getEnvironmentVariables() {
                    return {};
                }
            })()
    );
    LinkProvider.provide(
        () =>
            new (class extends LinkProvider {
                openLink() {}
                selectFile() {}
                openPath() {}
            })()
    );
    providePathImplementation(
        () =>
            ({
                join: (...p: string[]) => nodePath.join(...p),
                dirname: (p: string) => nodePath.dirname(p),
                extname: (p: string) => nodePath.extname(p),
                basename: (p: string, s?: string) => nodePath.basename(p, s),
                relative: (a: string, b: string) => nodePath.relative(a, b),
                resolve: (...p: string[]) => nodePath.resolve(...p),
                sep: nodePath.sep,
            }) as any
    );
    provideAppWindowImplementation(() => ({ getPlatform: () => 'win32' }));
    provideBufferImplementation(() => ({ from: (data: any, encoding?: 'utf8' | 'base64') => Buffer.from(data, encoding) }));
}
