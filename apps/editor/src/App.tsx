import { EDITOR_MIN_WIDTH_QUERY } from './shell/breakpoints';
import { EditorShell } from './shell/EditorShell';
import { SmallScreenNotice } from './shell/SmallScreenNotice';
import { useMediaQuery } from './shell/useMediaQuery';

export function App() {
  const wideEnough = useMediaQuery(EDITOR_MIN_WIDTH_QUERY);
  return wideEnough ? <EditorShell /> : <SmallScreenNotice />;
}
