import { ref } from "vue";

/*
 * Handy-Ansicht oder Computer-Ansicht. Die Fensterbreite allein genügt nicht: Quer gehalten ist ein Handy breiter als
 * 720 px, und mit „Desktopwebsite“ gibt der Browser vor, das Fenster sei rund 980 px breit. Deshalb zählt auch, ob das
 * Gerät ein Handy ist. style.css hängt an den Klassen `phone` und `narrow` von <html>.
 */

const PHONE_WIDTH = 720;
const NARROW_WIDTH = 900;
/** Kürzere Seite des Bildschirms: Handys liegen darunter, Tablets und Laptops mit Touchscreen darüber */
const PHONE_SCREEN = 600;

const isPhoneDevice = () => navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height, window.outerWidth || Infinity) < PHONE_SCREEN;

/** Wie breit das Fenster auf dem Handy wirklich ist. iPhones nennen auch quer gehalten die Maße vom Hochformat. */
function deviceWidth() {
  const landscape = screen.orientation?.type.startsWith("landscape") ?? screen.width > screen.height;
  const width = landscape ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  return Math.min(width, window.outerWidth || Infinity);
}

export const isPhone = ref(false);

function update() {
  const root = document.documentElement;
  const device = isPhoneDevice();
  isPhone.value = device || window.innerWidth <= PHONE_WIDTH;
  root.classList.toggle("phone", isPhone.value);
  root.classList.toggle("narrow", isPhone.value || window.innerWidth <= NARROW_WIDTH);

  // „Desktopwebsite“: Die Seite wird verkleinert dargestellt, also um dasselbe wieder vergrößern
  const zoom = device ? window.innerWidth / deviceWidth() : 1;
  if (zoom > 1.2) root.style.setProperty("--zoom", zoom.toFixed(3));
  else root.style.removeProperty("--zoom");
}

update();
window.addEventListener("resize", update);
screen.orientation?.addEventListener("change", update);
