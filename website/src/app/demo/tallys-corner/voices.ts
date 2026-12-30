export type VoiceRole = "narrator" | "male" | "female";

export const VOICE_STYLES = {
  narrator: { label: "Narrator", color: "#fbbf24", text: "text-[#2c1810]/70", active: "bg-amber-200/80 text-[#2c1810]" },
  male: { label: "Male dialogue", color: "#7fb7ad", text: "text-[#28635b]", active: "bg-[#7fb7ad]/45 text-[#19463f]" },
  female: { label: "Female dialogue", color: "#d99078", text: "text-[#914a39]", active: "bg-[#d99078]/35 text-[#753927]" },
} as const;
