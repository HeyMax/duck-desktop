/**
 * 场景图标组件 — 把场景 icon 字段渲染为 Lucide 图标
 * 如果是已知的图标名则用 Lucide，否则 fallback 到 emoji
 */

import {
  BarChart3, FileText, BookOpen, Mail, Phone,
  Sparkles, MessageSquare, PenTool, ShoppingBag,
  Users, Briefcase, GraduationCap, Heart,
  Zap, Globe, Camera, Music, Code,
  type LucideIcon,
} from 'lucide-react';

const ICON_MAP: Record<string, LucideIcon> = {
  'bar-chart': BarChart3,
  'file-text': FileText,
  'book': BookOpen,
  'mail': Mail,
  'phone': Phone,
  'sparkles': Sparkles,
  'message': MessageSquare,
  'pen': PenTool,
  'shopping': ShoppingBag,
  'users': Users,
  'briefcase': Briefcase,
  'graduation': GraduationCap,
  'heart': Heart,
  'zap': Zap,
  'globe': Globe,
  'camera': Camera,
  'music': Music,
  'code': Code,
};

interface SceneIconProps {
  icon: string;
  size?: number;
  color?: string;
  className?: string;
}

export function SceneIcon({ icon, size = 18, color, className }: SceneIconProps) {
  const IconComponent = ICON_MAP[icon];

  if (IconComponent) {
    return (
      <IconComponent
        size={size}
        color={color || 'currentColor'}
        strokeWidth={1.8}
        className={className}
      />
    );
  }

  return (
    <span className={className} style={{ fontSize: size - 2, lineHeight: 1 }}>
      {icon}
    </span>
  );
}
