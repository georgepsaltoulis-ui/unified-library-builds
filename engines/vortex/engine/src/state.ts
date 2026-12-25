export interface RequestState {
    gameId: string;
    gamePath: string;
    stagingPath: string;
}

interface Shared {
    root: string;
    current: RequestState;
}

export const state: Shared = { root: '', current: { gameId: '', gamePath: '', stagingPath: '' } };
