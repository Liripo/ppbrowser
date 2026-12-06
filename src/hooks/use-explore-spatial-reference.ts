import { useEffect, useRef, useState } from "react";
import { desktop, spatialReference } from "@/lib/api";
import { initialImageAlignment, type Dataset, type TissueImage, type Transform } from "@/lib/data";

interface ReferenceSession {
  started: boolean;
  image: TissueImage | null;
}

type ReferenceResult = { kind: "missing" } | { kind: "ready"; image: TissueImage; alignment: Transform };
type SpatialReference = ReferenceResult | { kind: "loading" };
const missing: ReferenceResult = { kind: "missing" };

export function useExploreSpatialReference(dataset: Dataset, projectionKey: string): SpatialReference {
  const current = useRef<ReferenceSession | null>(null);
  const [reference, setReference] = useState<{ dataset: Dataset; result: ReferenceResult } | null>(null);
  const available = desktop && dataset.hasSpatial && !dataset.demo;
  const requested = available && projectionKey === "spatial";

  useEffect(() => {
    if (!available) return;
    const session: ReferenceSession = { started: false, image: null };
    current.current = session;
    return () => {
      current.current = null;
      if (session.image) URL.revokeObjectURL(session.image.url);
    };
  }, [dataset, available]);

  useEffect(() => {
    const session = current.current;
    if (!requested || !session || session.started) return;
    session.started = true;
    void spatialReference(dataset).then(async image => {
      if (current.current !== session) {
        if (image) URL.revokeObjectURL(image.url);
        return;
      }
      if (!image) {
        setReference({ dataset, result: missing });
        return;
      }
      session.image = image;
      const tissue = new Image();
      tissue.src = image.url;
      await tissue.decode();
      if (current.current === session) {
        setReference({ dataset, result: { kind: "ready", image, alignment: initialImageAlignment(image) } });
      }
    }).catch(() => {
      if (current.current !== session) return;
      if (session.image) URL.revokeObjectURL(session.image.url);
      session.image = null;
      setReference({ dataset, result: missing });
    });
  }, [dataset, requested]);

  if (!requested) return missing;
  return reference?.dataset === dataset ? reference.result : { kind: "loading" };
}
