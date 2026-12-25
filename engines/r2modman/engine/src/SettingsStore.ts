import Game from '../model/game/Game';
import EnumResolver from '../model/enums/_EnumResolver';
import { SortNaming } from '../model/real_enums/sort/SortNaming';
import { SortDirection } from '../model/real_enums/sort/SortDirection';
import { SortLocalDisabledMods } from '../model/real_enums/sort/SortLocalDisabledMods';
import { GameSelectionViewMode } from '../model/enums/GameSelectionViewMode';
import { LaunchType } from '../model/real_enums/launch/LaunchType';
import type { ManagerSettingsInterfaceHolder } from '../r2mm/manager/SettingsDexieStore';

export const SETTINGS_DB_NAME = 'settings';

export default class SettingsStore {
    private holder: ManagerSettingsInterfaceHolder;

    constructor(public activeGame: Game) {
        this.holder = {
            global: {
                darkTheme: true,
                dataDirectory: '',
                expandedCards: false,
                funkyModeEnabled: false,
                ignoreCache: false,
                steamDirectory: null,
                lastSelectedGame: null,
                version: 2,
                favouriteGames: [],
                defaultGame: undefined,
                defaultStore: undefined,
                gameSelectionViewMode: GameSelectionViewMode.CARD,
                previewPanelWidth: 450,
                locale: 'en',
            },
            gameSpecific: {
                version: 2,
                gameDirectory: null,
                installedDisablePosition: EnumResolver.from<SortLocalDisabledMods>(SortLocalDisabledMods, SortLocalDisabledMods.CUSTOM),
                installedSortBy: EnumResolver.from<SortNaming>(SortNaming, SortNaming.CUSTOM),
                installedSortDirection: EnumResolver.from<SortDirection>(SortDirection, SortDirection.STANDARD),
                lastSelectedProfile: 'Default',
                launchParameters: '',
                linkedFiles: [],
                launchType: LaunchType.AUTO,
                lastSelectedPlatform: null,
            },
        };
    }

    async getLatest(): Promise<ManagerSettingsInterfaceHolder> {
        return this.holder;
    }

    async save(holder: ManagerSettingsInterfaceHolder) {
        this.holder = holder;
    }
}
