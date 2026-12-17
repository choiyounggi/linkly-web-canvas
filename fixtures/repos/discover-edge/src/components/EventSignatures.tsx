interface Item {
  id: string;
}

type Choice = 'b' | 'a';

export function EventSignatures(props: {
  onSave: (row: Item, index: number) => void;
  onPick: (value: Choice, note?: string) => void;
  onDone: () => Promise<void>;
  onMany: (...ids: string[]) => void;
  onOpen: ({ id }: Item) => void;
  onFlag: (flag: boolean | undefined) => void;
  onMaybe?: (() => void) | undefined;
}) {
  return <button onClick={() => props.onDone()} />;
}
