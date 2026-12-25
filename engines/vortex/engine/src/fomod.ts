// Vortex's own FOMOD installer (`@nexusmods/fomod-installer-native`, GPL-3.0, a native
// build of the C# installer Vortex ships). Without a user to ask it takes each page's
// preselected (or saved) options. With `Ask.interactive` it stops at the first page the
// user hasn't answered and fails with `INSTALLER_CHOICES_NEEDED`; the module sends the
// install again with that page's answer added, and the pages already answered are
// replayed through the installer's own `select` before it goes on.
import * as fs from 'fs';
import * as path from 'path';
import { getPluginPath, getStopPatterns, uniPatterns } from '@vortex-upstream/installer_fomod_shared/utils/gameSupport';
import { Ask, INSTALLER_CHOICES_NEEDED, Installer, Instruction, RpcFailure, StepAnswer } from './types';
import { VORTEX_VERSION } from './vortexVersion';

type Native = typeof import('@nexusmods/fomod-installer-native');

let native: Native | undefined;
function load(): Native {
    native ??= require('@nexusmods/fomod-installer-native') as Native;
    return native;
}

const hasConfig = (files: string[]) => files.some((f) => f.replace(/\\/g, '/').toLowerCase() === 'fomod/moduleconfig.xml');

export interface FomodChoices {
    type: 'fomod';
    options: Array<{ name: string; groups: Array<{ name: string; choices: Array<{ name: string; idx: number }> }> }>;
}

function presetFrom(choices: unknown): FomodChoices['options'] | null {
    const c = choices as FomodChoices | undefined;
    return c && c.type === 'fomod' && Array.isArray(c.options) ? c.options : null;
}

const GROUP_KINDS: Record<string, string> = {
    SelectExactlyOne: 'exactly_one',
    SelectAtMostOne: 'at_most_one',
    SelectAtLeastOne: 'at_least_one',
    SelectAny: 'any',
    SelectAll: 'all',
};

const OPTION_STATES: Record<string, string> = {
    Required: 'required',
    Optional: 'optional',
    Recommended: 'recommended',
    NotUsable: 'not_usable',
    CouldBeUsable: 'could_be_usable',
};

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp', '.webp': 'image/webp' };
const MAX_IMAGE = 768 * 1024;

/** An option's picture as a `data:` address, only from inside the unpacked mod and not too big. */
export function imageData(root: string, rel: string | undefined): string | undefined {
    if (!rel) return undefined;
    const type = IMAGE_TYPES[path.extname(rel).toLowerCase()];
    if (!type) return undefined;
    const base = path.resolve(root);
    const full = path.resolve(base, rel.replace(/\\/g, '/'));
    if (full !== base && !full.startsWith(base + path.sep)) return undefined;
    try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > MAX_IMAGE) return undefined;
        return `data:${type};base64,${fs.readFileSync(full).toString('base64')}`;
    } catch {
        return undefined;
    }
}

/** One installer page as the module protocol's `InstallerStep`. */
export function promptStep(step: any, root: string, previous: FomodChoices['options'] | null) {
    const before = previous?.find((o) => o.name === step.name);
    return {
        id: String(step.id),
        name: String(step.name ?? ''),
        groups: (step.optionalFileGroups?.group ?? []).map((g: any) => {
            const had = before?.groups.find((x) => x.name === g.name);
            return {
                id: String(g.id),
                name: String(g.name ?? ''),
                kind: GROUP_KINDS[g.type] ?? 'any',
                options: (g.options ?? []).map((o: any) => {
                    const state = OPTION_STATES[o.type] ?? 'optional';
                    const usable = state !== 'not_usable';
                    const picked = had && usable && state !== 'required' ? had.choices.some((c) => c.name === o.name) : !!o.selected;
                    const description = typeof o.description === 'string' && o.description.trim() ? o.description.trim() : undefined;
                    return { id: String(o.id), name: String(o.name ?? ''), description, image: imageData(root, o.image), selected: picked, state };
                }),
            };
        }),
    };
}

export function fomodInstallers(gameDetails: () => { stopPatterns?: string[] } | undefined, ask: () => Ask | undefined = () => undefined): Installer[] {
    const make = (priority: number, basic: boolean): Installer => ({
        id: 'fomod',
        priority,
        builtin: true,
        async test(files) {
            if (!basic && !hasConfig(files)) return { supported: false, requiredFiles: [] };
            const r = load().NativeModInstaller.testSupported(files, basic ? ['Basic'] : ['XmlScript']);
            return { supported: r.supported, requiredFiles: r.requiredFiles ?? [] };
        },
        async install(files, destinationPath, gameId, _progress, choices) {
            const n = load();
            const fixed = gameDetails();
            const stop = fixed?.stopPatterns ?? getStopPatterns(gameId, { details: fixed } as never);
            const saved = presetFrom(choices);
            const how = ask();
            const interactive = !basic && how?.interactive === true;
            const answers = new Map<string, StepAnswer>((how?.answers ?? []).map((a) => [String(a.step), a]));
            // Asking the user replaces the saved choices: they only preselect what the pages show.
            const preset = interactive ? null : saved;
            let select: ((step: number, group: number, options: number[]) => void) | undefined;
            let cont: ((forward: boolean, step: number) => void) | undefined;
            let cancel: (() => void) | undefined;
            let moduleName = '';
            const seen = new Map<number, any>();
            const applied = new Set<string>();
            const passed = new Set<string>();
            let asked: unknown;
            const next = (current: number) =>
                setImmediate(() => {
                    passed.add(String(current));
                    cont?.(true, current);
                });
            const installer = new n.NativeModInstaller(
                () => [],
                () => VORTEX_VERSION,
                () => '0.0.0',
                () => '0.0.0',
                (name, _image, selectCb, contCb, cancelCb) => {
                    moduleName = name;
                    select = selectCb;
                    cont = contCb;
                    cancel = cancelCb;
                },
                () => undefined,
                (steps, current) => {
                    for (const step of steps) seen.set(step.id, step);
                    if (!interactive) {
                        next(current);
                        return;
                    }
                    const step = steps.find((s) => s.id === current);
                    if (!step) {
                        next(current);
                        return;
                    }
                    const key = String(step.id);
                    const answer = answers.get(key);
                    if (answer && !applied.has(key)) {
                        applied.add(key);
                        for (const g of answer.groups) select?.(step.id, Number(g.group), g.options.map(Number));
                        next(current);
                        return;
                    }
                    // `select` reports the same page again at once; the step goes on by itself.
                    if (applied.has(key) && !passed.has(key)) return;
                    // No answer, or the installer stayed on this page after one (it wasn't valid): ask.
                    if (asked === undefined) {
                        const before = [...answers.values()].filter((a) => a.step !== key && applied.has(String(a.step)));
                        asked = { installer: 'FOMOD', mod_name: moduleName, step: promptStep(step, destinationPath, saved), choices: before };
                        setImmediate(() => cancel?.());
                    }
                },
            );
            const result = await installer.install(files, stop.length ? stop : uniPatterns, getPluginPath(gameId), destinationPath, preset, preset !== null, true);
            if (asked !== undefined) throw new RpcFailure(INSTALLER_CHOICES_NEEDED, 'This mod has installer options to choose.', asked);
            if (!result) throw new Error('The FOMOD installer was cancelled');
            const options = [...seen.values()].map((step) => ({
                name: step.name,
                groups: (step.optionalFileGroups?.group ?? []).map((g: any) => ({
                    name: g.name,
                    choices: g.options.filter((o: any) => o.selected).map((o: any) => ({ name: o.name, idx: o.id })),
                })),
            }));
            const instructions: Instruction[] = result.instructions.map((i) => ({ ...i, data: i.data ? Buffer.from(i.data) : undefined }));
            if (options.length) instructions.push({ type: 'attribute', key: 'installerChoices', value: { type: 'fomod', options } });
            return { instructions };
        },
    });
    return [make(10, false), make(100, true)];
}
