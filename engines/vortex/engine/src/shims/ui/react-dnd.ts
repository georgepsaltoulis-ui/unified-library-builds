const wrap = () => <T>(component: T): T => component;
export const DragSource = wrap;
export const DropTarget = wrap;
