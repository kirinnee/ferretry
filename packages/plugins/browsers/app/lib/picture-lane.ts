/** A picture that has arrived and is waiting to be shown: its object URL, how sharp it is and its place in the order of arrival. */
export interface LanePicture {
  readonly url: string;
  /** The scale the picture was drawn at: a picture of another scale than the one on screen is decoded before it replaces it. */
  readonly scale: number;
  /** Increases with every picture that arrives: a picture is shown only if it is newer than the one on screen. */
  readonly arrival: number;
}

export interface PictureLanePorts<P extends LanePicture> {
  /** Has the picture decoded for its scale, so that showing it never resizes the box. A failure is shown anyway. */
  readonly preload: (url: string, scale: number) => Promise<void>;
  /** Gives the object URL of a picture that will never be shown up. */
  readonly release: (url: string) => void;
  /** Shows the picture: the caller owns its URL from here on. Called only for a picture newer than the one on screen. */
  readonly show: (picture: P) => void;
  /** The scale and arrival of the picture on screen now. */
  readonly onScreen: () => { readonly scale: number; readonly arrival: number };
  /** Whether the picture still belongs to the page and the socket the viewer shows now. */
  readonly current: (picture: P) => boolean;
}

/**
 * SHOWS PICTURES IN THE ORDER THEY ARRIVED WITHOUT EVER FALLING BEHIND OR RESIZING THE BOX.
 *
 * A picture at the scale on screen is shown at once, as it always was. One of another scale (a sharp picture after a soft one, or the
 * soft ones again when the page moves) is decoded first, and while it is the lane holds ONE decode and ONE waiting picture: a newer
 * arrival REPLACES the waiting one and gives its URL up at once, so a stream faster than the decoder keeps advancing the screen and
 * leaks nothing. A finished decode is shown when it is newer than what is on screen and still the current page and socket; a
 * newer picture shown meanwhile makes it obsolete, and it is given up. {@link PictureLane.drop} (a page switch, a closed socket,
 * a reconnect, an unmount) ends everything pending: nothing late can draw, bind input or touch the state of what replaced it.
 */
export class PictureLane<P extends LanePicture> {
  private decoding: P | null = null;
  private waiting: P | null = null;

  constructor(private readonly ports: PictureLanePorts<P>) {}

  /** A picture arrived. */
  offer(picture: P): void {
    if (this.obsolete(picture)) {
      this.ports.release(picture.url);
      return;
    }
    if (picture.scale === this.ports.onScreen().scale) {
      this.present(picture);
      return;
    }
    if (this.decoding !== null) {
      if (this.waiting !== null) this.ports.release(this.waiting.url);
      this.waiting = picture;
      return;
    }
    this.decoding = picture;
    const done = (): void => this.finished(picture);
    void this.ports.preload(picture.url, picture.scale).then(done, done);
  }

  /** The page, the socket or the viewer ended: every picture still pending is given up now, and a decode that finishes later does nothing. */
  drop(): void {
    const pending = [this.decoding, this.waiting];
    this.decoding = null;
    this.waiting = null;
    for (const picture of pending) if (picture !== null) this.ports.release(picture.url);
  }

  private obsolete(picture: P): boolean {
    return picture.arrival <= this.ports.onScreen().arrival || !this.ports.current(picture);
  }

  private present(picture: P): void {
    this.ports.show(picture);
    // What waits was decoded for a screen that is now older than this one.
    if (this.waiting !== null && this.waiting.arrival < picture.arrival) {
      this.ports.release(this.waiting.url);
      this.waiting = null;
    }
  }

  private finished(picture: P): void {
    if (this.decoding !== picture) return;
    this.decoding = null;
    if (this.obsolete(picture)) this.ports.release(picture.url);
    else this.present(picture);
    const next = this.waiting;
    this.waiting = null;
    if (next !== null) this.offer(next);
  }
}
