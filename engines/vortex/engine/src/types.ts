export class RpcFailure extends Error {
    constructor(public code: number, message: string, public data?: unknown) {
        super(message);
    }
}

/** `INSTALLER_CHOICES_NEEDED` in the module protocol: an installer page the user has to answer. */
export const INSTALLER_CHOICES_NEEDED = -32014;

export interface StepAnswer {
    step: string;
    groups: Array<{ group: string; options: string[] }>;
}

/** How the next install may ask the user (from the module's `mods.install`). */
export interface Ask {
    interactive: boolean;
    answers: StepAnswer[];
}

export interface Instruction {
    type: string;
    source?: string;
    destination?: string;
    data?: Buffer;
    key?: string;
    value?: unknown;
    [more: string]: unknown;
}

export interface Installer {
    id: string;
    priority: number;
    builtin?: boolean;
    folder?: string;
    test(files: string[], gameId: string, archivePath?: string, details?: unknown): Promise<{ supported: boolean; requiredFiles: string[] }>;
    install(
        files: string[],
        destinationPath: string,
        gameId: string,
        progress: (perc: number) => void,
        choices?: unknown,
        unattended?: boolean,
        archivePath?: string,
        details?: unknown,
    ): Promise<{ instructions: Instruction[] }>;
}

export interface RegisteredGame {
    folder: string;
    def: any;
    stub: boolean;
}

export interface RegisteredModType {
    id: string;
    priority: number;
    isSupported: (gameId: string) => unknown;
    getPath: (game: unknown) => string;
}
