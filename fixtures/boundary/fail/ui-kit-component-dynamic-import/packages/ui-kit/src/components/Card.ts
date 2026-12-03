// Fails ui-kit-components-standalone: a dynamic import still needs the other file
// to exist when this one is copied alone into an exported project.
export const loadButton = () => import('./Button');
