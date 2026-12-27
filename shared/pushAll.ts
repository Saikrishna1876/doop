/** Put every item on the end of a list. `list.push(...items)` hands each over as an argument, and throws a RangeError
 *  for a list of some 100,000: an element may have that many children. */
export function pushAll<Item>(list: Item[], items: Iterable<Item>) {
  for (const item of items) list.push(item)
}
