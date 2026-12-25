const notAvailable = (name: string) => (): never => {
    throw new Error(`${name} is not available in unified-library's Vortex engine`);
};
export const connect = () => <T>(component: T): T => component;
export const useSelector = notAvailable('useSelector');
export const useStore = notAvailable('useStore');
export const useDispatch = notAvailable('useDispatch');
