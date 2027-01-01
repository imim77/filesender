import { ArrowUpRight } from 'lucide-react';

export default function Navigation() {
  return (
    <nav className="flex h-[clamp(58px,5.1vw,80px)] flex-none items-center justify-end px-[15px] desktop:px-[clamp(24px,3.8vw,64px)]">
      <a
        className="flex items-center gap-1 text-[13px] tracking-caption underline-offset-4 hover:underline desktop:text-caption"
        href="https://github.com/imim77/filesender#readme"
        target="_blank"
        rel="noopener noreferrer"
      >
        About project <ArrowUpRight size={15} aria-hidden />
      </a>
    </nav>
  );
}
