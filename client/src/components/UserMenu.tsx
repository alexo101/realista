import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link } from "wouter";
import { useUser } from "@/contexts/user-context";
import { useLanguage } from "@/contexts/language-context";
import { Briefcase, Globe2, LogOut, Shield, User } from "lucide-react";

interface UserMenuProps {
  landingSection: string;
}

export function UserMenu({ landingSection }: UserMenuProps) {
  const { user, logout } = useUser();
  const { t } = useLanguage();

  if (!user) return null;

  const displayName = user.name || (user.email ? user.email.split('@')[0] : t('nav.user_default'));

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="flex min-w-0 max-w-full items-center gap-2">
          <User className="h-5 w-5 shrink-0" />
          <span className="truncate">{displayName}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {user.agentType === "super_admin" && (
          <DropdownMenuItem asChild>
            <Link href="/super-admin" className="cursor-pointer">
              <Shield className="mr-2 h-4 w-4" />
              <span>{t("nav.super_admin")}</span>
            </Link>
          </DropdownMenuItem>
        )}
        {user.agentType === "network_admin" && (
          <DropdownMenuItem asChild>
            <Link href="/admin-red" className="cursor-pointer">
              <Briefcase className="mr-2 h-4 w-4" />
              <span>{t("nav.manage_network")}</span>
            </Link>
          </DropdownMenuItem>
        )}
        {user.isClient && user.clientUuid && (
          <DropdownMenuItem asChild>
            <Link href={`/perfil-cliente/${user.clientUuid}/perfil`} className="cursor-pointer">
              <User className="h-4 w-4 mr-2" />
              <span>{t("nav.profile")}</span>
            </Link>
          </DropdownMenuItem>
        )}
        {!user.isClient && user.agentType !== "network_admin" && user.agentType !== "super_admin" && user.agentUuid && (
          <DropdownMenuItem asChild>
            <Link href={`/gestionar/${user.agentUuid}/${landingSection}`} className="cursor-pointer">
              <Briefcase className="mr-2 h-4 w-4" />
              <span>{t("nav.dashboard")}</span>
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link href="/preferencias" className="cursor-pointer">
            <Globe2 className="mr-2 h-4 w-4" />
            <span>{t("nav.preferences")}</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={logout} className="text-red-600">
          <LogOut className="h-4 w-4 mr-2" />
          <span>{t('nav.logout')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
