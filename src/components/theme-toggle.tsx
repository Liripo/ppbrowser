import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/hooks/use-theme";
import { Button } from "./ui/button";

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const label = theme === "light" ? "切换到黑夜模式" : "切换到白天模式";
  const Icon = theme === "light" ? Moon : Sun;
  return (
    <Button type="button" variant="outline" size="icon" className={className}
      aria-label={label} title={label} onClick={toggleTheme}>
      <Icon aria-hidden="true" />
    </Button>
  );
}
