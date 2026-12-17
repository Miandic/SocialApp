export const GOOGLE_FONTS = [
  "Inter",
  "Roboto",
  "Open Sans",
  "Lato",
  "Montserrat",
  "Nunito",
  "Poppins",
  "Raleway",
  "Source Sans Pro",
  "Work Sans",
  "Oswald",
  "Exo 2",
  "Fira Sans",
  "Josefin Sans",
  "Quicksand",
  "Varela Round",
  "Merriweather",
  "Playfair Display",
  "Libre Baskerville",
  "EB Garamond",
  "Cormorant Garamond",
  "Lora",
  "Crimson Text",
  "Pacifico",
  "Lobster",
  "Dancing Script",
  "Sacramento",
  "Caveat",
  "Satisfy",
  "Indie Flower",
  "Permanent Marker",
  "Shadows Into Light",
  "Architects Daughter",
  "Amatic SC",
  "Comfortaa",
  "Bebas Neue",
  "Righteous",
  "Russo One",
  "Staatliches",
  "Teko",
  "Cinzel",
  "Uncial Antiqua",
  "MedievalSharp",
  "Pirata One",
  "Source Code Pro",
  "Fira Code",
  "Inconsolata",
  "Space Mono",
  "VT323",
  "Press Start 2P",
  "Bungee",
  "Orbitron",
];

export function loadGoogleFont(name) {
  if (!GOOGLE_FONTS.includes(name)) return;
  const id = `gf-${name.replace(/\s+/g, "-")}`;
  if (document.getElementById(id)) return;
  const link = document.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(name)}&display=swap`;
  document.head.appendChild(link);
}

export const sizes = { sm: "0.8em", lg: "1.3em", xl: "1.85em", xxl: "2.5em" };

export const COLOR_PALETTE = [
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#eab308",
  "#84cc16",
  "#22c55e",
  "#10b981",
  "#06b6d4",
  "#3b82f6",
  "#6366f1",
  "#8b5cf6",
  "#ec4899",
  "#ffffff",
  "#d1d5db",
  "#9ca3af",
  "#6b7280",
  "#374151",
  "#1f2937",
  "#000000",
  "custom",
];
