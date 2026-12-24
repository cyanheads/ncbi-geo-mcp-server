/**
 * @fileoverview Names that are free, made by numbering those that are not.
 * @module services/files/free-name
 */

/**
 * Gives `name` itself while it is free, and otherwise the first free one of `name_2`, `name_3`. What `isTaken` once
 * says of a name has to stay true, and has to be true of each name given out: a number passed over is not asked about
 * again.
 */
export function freeNames(isTaken: (name: string) => boolean): (name: string) => string {
  const nextNumbers = new Map<string, number>();
  return (name) => {
    let free = name;
    let number = nextNumbers.get(name) ?? 2;
    while (isTaken(free)) free = `${name}_${number++}`;
    nextNumbers.set(name, number);
    return free;
  };
}
