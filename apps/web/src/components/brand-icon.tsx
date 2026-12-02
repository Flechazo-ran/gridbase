import Image from "next/image";

interface BrandIconProps {
  className?: string;
}

export function BrandIcon({ className }: BrandIconProps) {
  const classes = className ? `brand-icon ${className}` : "brand-icon";

  return (
    <Image
      alt="GridBase Logo"
      className={classes}
      height={32}
      sizes="32px"
      src="/brand/app-icon.png"
      unoptimized
      width={32}
    />
  );
}
