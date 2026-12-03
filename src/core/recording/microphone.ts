// The microphone the owner chose (settings: `microphone`), by its name. The capture window's session is in
// memory, so the ids Chromium gives its devices are new at every start of the app: only the name stays. This is
// the part of the capture page that needs no page: which names to offer, which device a name is, and how the
// chosen one is opened with the system's microphone to fall back on.

/** What `enumerateDevices` gives, as far as this needs it. */
export type InputDevice = { kind: string; deviceId: string; label: string; groupId: string };

/** As long as a name in the settings may be (core/settings/schema.ts). */
export const MICROPHONE_NAME_MAX = 200;

// Chromium lists the system's choice as entries of their own beside the real devices ("Default - ...", and on
// Windows "Communications - ..."). They are not a device to choose: choosing none is how the system's is used.
const SYSTEM_ENTRIES = new Set(['default', 'communications']);

const real = (d: InputDevice): boolean =>
  d.kind === 'audioinput' &&
  !SYSTEM_ENTRIES.has(d.deviceId) &&
  d.label !== '' &&
  d.label.length <= MICROPHONE_NAME_MAX;

/** The microphones to choose from, each name once, in the order of the system. Empty while names are hidden. */
export function microphoneNames(devices: readonly InputDevice[]): string[] {
  return [...new Set(devices.filter(real).map((d) => d.label))];
}

/** The device of that name, when it is connected. */
export function pickMicrophone(devices: readonly InputDevice[], name: string): InputDevice | undefined {
  if (name === '') return undefined;
  return devices.find((d) => real(d) && d.label === name);
}

export type MicrophoneIo<S> = {
  devices(): Promise<InputDevice[]>;
  /** The device of this id, or the system's microphone without one. Rejects as getUserMedia does. */
  open(deviceId?: string): Promise<S>;
  close(stream: S): void;
  /** The group of the device a stream is of, to know the system's microphone when it is the chosen one. */
  groupOf(stream: S): string | undefined;
};

/**
 * Opens the microphone of that name, or the system's when there is no name, the name is not connected, or its
 * device does not open. chosen: whether the stream is the named one's; undefined when no name was given.
 *
 * A page may read names only once it holds a microphone (it depends on the system's permission). Then the
 * system's microphone is opened first, and it gives way to the chosen one when that is another device.
 */
export async function openMicrophone<S>(
  name: string,
  io: MicrophoneIo<S>,
): Promise<{ stream: S; chosen: boolean | undefined }> {
  if (name === '') return { stream: await io.open(), chosen: undefined };
  // A list that cannot be read is as one with no names: the system's microphone is what is left.
  const listed = async (): Promise<InputDevice[]> => {
    try {
      return await io.devices();
    } catch {
      return [];
    }
  };
  const named = async (device: InputDevice): Promise<S | undefined> => {
    try {
      return await io.open(device.deviceId);
    } catch {
      return undefined; // unplugged since it was listed, or it refuses: the system's one is next
    }
  };
  const before = await listed();
  if (microphoneNames(before).length > 0) {
    const device = pickMicrophone(before, name);
    const stream = device && (await named(device));
    return stream ? { stream, chosen: true } : { stream: await io.open(), chosen: false };
  }
  const system = await io.open();
  const now = await listed();
  const device = pickMicrophone(now, name);
  if (!device) return { stream: system, chosen: false };
  if (aloneInGroup(now, device) && io.groupOf(system) === device.groupId)
    return { stream: system, chosen: true };
  io.close(system);
  const stream = await named(device);
  return stream ? { stream, chosen: true } : { stream: await io.open(), chosen: false };
}

// The system's stream is known as the chosen microphone by the group of its device. That only tells them apart
// when the group has one microphone: a sound card may list its microphone and its line in as one group.
const aloneInGroup = (devices: readonly InputDevice[], device: InputDevice): boolean =>
  device.groupId !== '' && devices.filter((d) => real(d) && d.groupId === device.groupId).length === 1;

/**
 * Whether the stream that is open should give way because the system's microphone is another one now. Never
 * for the microphone the owner chose: that one stays until it is gone itself, which ends its stream.
 */
export function systemChanged(
  open: { chosen: boolean; group: string | undefined },
  devices: readonly InputDevice[],
): boolean {
  if (open.chosen || !open.group) return false;
  const now = devices.find((d) => d.kind === 'audioinput' && d.deviceId === 'default');
  return now !== undefined && now.groupId !== open.group;
}

/** What the owner is told when the chosen microphone is not the one in use. Never more than its name. */
export const MICROPHONE_NOTICE = (name: string): string =>
  `${name} is not connected. The system's microphone is used.`;

/** No more than one notification for a name in this long, whatever a window says of it. */
export const MICROPHONE_NOTICE_GAP_MS = 60_000;

/**
 * What to do when a capture window says which microphone it opened (windowSource.ts `opened`): the owner is told
 * that the chosen one is missing once, and again only after it was in use in between or another one was chosen.
 * Never twice within a minute for one name: a window that said yes and no in turns would otherwise notify
 * without end.
 */
export function microphoneNotice(
  name: () => string,
  tell: (name: string) => void,
  now: () => number = Date.now,
): (chosen: boolean) => void {
  let told: string | undefined; // the name the owner knows is missing
  let last: { name: string; at: number } | undefined;
  return (chosen) => {
    if (chosen) {
      told = undefined;
      return;
    }
    const wanted = name();
    if (wanted === '' || wanted === told) return;
    // Held back by the minute, it is not told yet: the next open after the minute tells it.
    if (last && last.name === wanted && now() - last.at < MICROPHONE_NOTICE_GAP_MS) return;
    told = wanted;
    last = { name: wanted, at: now() };
    tell(wanted);
  };
}
