import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import jsonSchema from '../assets/data/ecosystemValidationSchema.json';
import LoggerProvider, { LogSeverity } from '../providers/ror2/logging/LoggerProvider';

interface GameList {
    games: Record<string, unknown>;
    modloaderPackages: unknown[];
}

function isGameList(list: unknown): list is GameList {
    const { games, modloaderPackages } = (list ?? {}) as Partial<GameList>;
    return typeof games === 'object' && games !== null && Array.isArray(modloaderPackages);
}

export function withoutUnreadableEntries(list: unknown): unknown {
    if (!isGameList(list)) return list;
    const ajv = new Ajv();
    addFormats(ajv);
    const validate = ajv.compile(jsonSchema);
    const withoutEntries = { ...list, games: {}, modloaderPackages: [] };
    if (!validate(withoutEntries)) return list;
    const isReadable = (name: string, entry: Partial<GameList>) => {
        if (validate({ ...withoutEntries, ...entry })) return true;
        LoggerProvider.instance.Log(
            LogSeverity.ERROR,
            `Thunderstore's game list: skipped ${name}: ${ajv.errorsText(validate.errors)}`
        );
        return false;
    };
    return {
        ...list,
        games: Object.fromEntries(
            Object.entries(list.games).filter(([id, game]) => isReadable(`the game "${id}"`, { games: { [id]: game } }))
        ),
        modloaderPackages: list.modloaderPackages.filter((loader) =>
            isReadable(`the mod loader ${JSON.stringify(loader)}`, { modloaderPackages: [loader] })
        ),
    };
}
