export const withTranslation = () => <T>(component: T): T => component;
export const useTranslation = (): never => {
    throw new Error('useTranslation is not available in unified-library\'s Vortex engine');
};
