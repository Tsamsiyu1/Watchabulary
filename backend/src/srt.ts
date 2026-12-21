export interface Subtitle {
  number: number;
  startTime: number;
  endTime: number;
  text: string;
}

function parseTime(time: string): number {
  const match = time.match(
    /^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/,
  );

  if (!match) {
    throw new Error(`Invalid SRT timestamp: ${time}`);
  }

  const [, hours, minutes, seconds, milliseconds] = match;

  return (
    Number(hours) * 60 * 60 * 1000 +
    Number(minutes) * 60 * 1000 +
    Number(seconds) * 1000 +
    Number(milliseconds)
  );
}

export function parseSrt(input: string): Subtitle[] {
  const normalized = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  const blocks = normalized
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  return blocks.map((block) => {
    const lines = block.split("\n");

    if (lines.length < 3) {
      throw new Error(`Invalid SRT block:\n${block}`);
    }

    const number = Number(lines[0]);

    if (!Number.isInteger(number)) {
      throw new Error(`Invalid subtitle number: ${lines[0]}`);
    }

    const timeMatch = lines[1].match(
      /^(.+?)\s*-->\s*(.+?)(?:\s+.*)?$/,
    );

    if (!timeMatch) {
      throw new Error(`Invalid SRT timing line: ${lines[1]}`);
    }

    const [, start, end] = timeMatch;

    return {
      number,
      startTime: parseTime(start),
      endTime: parseTime(end),
      text: lines.slice(2).join("\n"),
    };
  });
}