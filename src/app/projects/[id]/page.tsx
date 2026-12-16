import { Suspense } from "react";
import { Workspace } from "@/components/Workspace";

export default function ProjectPage() {
  return (
    <Suspense fallback={<p className="text-sm text-stone-500">Loading project…</p>}>
      <Workspace />
    </Suspense>
  );
}
