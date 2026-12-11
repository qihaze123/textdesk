export const menuKeys = '123456789abcdefghijklmnopqrstuvwxyz';

const identity = (item) => item?.id ?? item?.label;

// A shortcut stays with its action until the player leaves the open menu.
export function retainMenuChoices(previous, next) {
  const shortcuts = previous.shortcuts ?? new Map(previous.items.map((item) => [identity(item), item.key]));
  const used = new Set(shortcuts.values());
  for (const item of next.items) {
    if (!shortcuts.has(identity(item))) {
      const key = [...menuKeys].find((candidate) => !used.has(candidate));
      if (key) shortcuts.set(identity(item), key);
      used.add(key);
    }
    item.key = shortcuts.get(identity(item));
  }
  next.shortcuts = shortcuts;
  const selected = identity(previous.items[previous.index]);
  const index = next.items.findIndex((item) => identity(item) === selected);
  next.index = index >= 0 ? index : next.items.findIndex((item) => item.label === next.backLabel);
  return index >= 0;
}
