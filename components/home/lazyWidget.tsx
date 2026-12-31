import { useEffect, useRef, useState, type ReactNode } from 'react';

export default function LazyHomeWidget({
  children,
  minHeight = 96,
}: {
  children: ReactNode;
  minHeight?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    if (typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '80px 0px' },
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={containerRef}>
      {isVisible ? (
        children
      ) : (
        <div
          aria-hidden='true'
          className='w-full animate-pulse rounded-lg bg-zinc-100/70 dark:bg-zinc-800/40'
          style={{ minHeight }}
        />
      )}
    </div>
  );
}
