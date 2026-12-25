import * as path from 'path';
import { state } from '../state';

export default function getVortexPath(name: string): string {
    return path.join(state.root, 'vortex-paths', name);
}
