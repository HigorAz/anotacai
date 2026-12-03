/** The part of the parser that the tests use. */
declare module 'commonmark' {
  export type Node = {
    readonly type: string;
    readonly literal: string | null;
    readonly destination: string | null;
    readonly level: number;
    walker(): { next(): { entering: boolean; node: Node } | null };
  };
  export class Parser {
    parse(text: string): Node;
  }
}
