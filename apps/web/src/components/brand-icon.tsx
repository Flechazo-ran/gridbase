import Image from "next/image";

interface BrandIconProps {
  className?: string;
}

export function BrandIcon({ className }: BrandIconProps) {
  const classes = className ? `brand-icon ${className}` : "brand-icon";

  return (
    <Image
      alt="客户合同管理系统 Logo"
      className={classes}
      height={32}
      sizes="32px"
      src="/brand/app-icon.png"
      unoptimized
      width={32}
    />
  );
}
