export default function Avatar({ src, alt = '' }: { src: string; alt?: string }) {
  return <img src={src} alt={alt} />;
}
