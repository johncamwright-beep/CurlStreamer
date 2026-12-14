"use client";
import { useEffect, useLayoutEffect, useState } from "react";
import type { PreviewFrame } from "@/lib/curlcoach/rolling-preview";
export function BufferedPicture({
  frame,
  onFrame,
}: {
  frame: PreviewFrame;
  onFrame: (at: number | null) => void;
}) {
  const [image, setImage] = useState<{ url: string; at: number }>();
  const [loaded, setLoaded] = useState<number | null>(null);
  useLayoutEffect(() => {
    onFrame(loaded === frame.at ? loaded : null);
  }, [loaded, frame.at, onFrame]);
  useEffect(() => {
    const url = URL.createObjectURL(frame.jpeg);
    setImage({ url, at: frame.at });
    return () => URL.revokeObjectURL(url);
  }, [frame]);
  return image ? (
    <img
      className="shot-flag-video"
      src={image.url}
      alt="Selected Studio frame"
      onLoad={() => {
        if (image.at === frame.at) setLoaded(frame.at);
      }}
      onError={() => setLoaded(null)}
    />
  ) : null;
}
