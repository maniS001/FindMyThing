import { ArrowRight, Crosshair, Minus, Plus, X } from "lucide-react-native";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { CARTO_VOYAGER_TILE_URL } from "../constants/api";
import { useTheme } from "../contexts/ThemeContext";

export interface MapPinItem {
  id: string;
  kind: "LOST" | "FOUND";
  title: string;
  subtitle: string;
  location: string;
  latitude: number;
  longitude: number;
  reporterLatitude?: number;
  reporterLongitude?: number;
  cashPrize?: string;
  distanceKm?: number;
  imageUri?: string;
  raw: any;
}

interface LiveMapCanvasProps {
  pins: MapPinItem[];
  selectedId?: string | null;
  onSelectPin?: (pin: MapPinItem) => void;
  onOpenPin?: (pin: MapPinItem) => void;
  userCoords?: { latitude: number; longitude: number } | null;
  height?: number;
  borderRadius?: number;
  bottomInset?: number;
  radiusLabel?: string;
  circleRadiusMeters?: number;
  onRecenter?: () => void;
  onMapPress?: () => void;
  showSequentialTooltip?: boolean;
}

function loadLeaflet(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if ((window as any).L && (window as any).L.map) return Promise.resolve(true);

  return new Promise((resolve) => {
    if (!document.getElementById("findmything-leaflet-css")) {
      const link = document.createElement("link");
      link.id = "findmything-leaflet-css";
      link.rel = "stylesheet";
      link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      document.head.appendChild(link);
    }

    if (!document.getElementById("findmything-leaflet-style")) {
      const style = document.createElement("style");
      style.id = "findmything-leaflet-style";
      style.textContent = `
                .leaflet-div-icon.fmt-marker-icon {
                    background: transparent !important;
                    border: none !important;
                    overflow: visible !important;
                }
                .fmt-pin-wrap {
                    position: absolute;
                    left: 0;
                    top: 0;
                    width: max-content;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    transform: translate(-50%, -100%);
                    cursor: pointer;
                    transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1), filter 160ms ease;
                    filter: drop-shadow(0 4px 10px rgba(15, 23, 42, 0.16));
                    pointer-events: auto;
                }
                .fmt-pin-wrap.active {
                    transform: translate(-50%, -100%) scale(1.08);
                    filter: drop-shadow(0 6px 16px rgba(37, 99, 235, 0.32));
                }
                .fmt-pin-bubble {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    padding: 3px 7px 3px 5.5px;
                    border-radius: 9999px;
                    background: rgba(255, 255, 255, 0.96);
                    backdrop-filter: blur(8px);
                    -webkit-backdrop-filter: blur(8px);
                    color: #0F172A;
                    font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif;
                    font-size: 9.5px;
                    font-weight: 700;
                    letter-spacing: -0.01em;
                    border: 1.5px solid rgba(15, 23, 42, 0.12);
                    white-space: nowrap;
                    max-width: 108px;
                    line-height: 1.2;
                    box-sizing: border-box;
                }
                .fmt-pin-wrap.active .fmt-pin-bubble {
                    color: #FFFFFF;
                    border-color: #FFFFFF;
                }
                .fmt-pin-status {
                    width: 6px;
                    height: 6px;
                    border-radius: 9999px;
                    flex-shrink: 0;
                    box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.85);
                }
                .fmt-pin-label {
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .fmt-pin-tail {
                    width: 0;
                    height: 0;
                    margin-top: -1px;
                    border-left: 4.5px solid transparent;
                    border-right: 4.5px solid transparent;
                    border-top: 5.5px solid rgba(15, 23, 42, 0.14);
                    position: relative;
                    pointer-events: none;
                }
                .fmt-pin-tail-inner {
                    position: absolute;
                    left: -3.5px;
                    top: -6.5px;
                    width: 0;
                    height: 0;
                    border-left: 3.5px solid transparent;
                    border-right: 3.5px solid transparent;
                    border-top: 4.5px solid #FFFFFF;
                }
                .fmt-pin-dot {
                    width: 6px;
                    height: 6px;
                    border-radius: 9999px;
                    background: #2563EB;
                    border: 1.5px solid #ffffff;
                    margin-top: -1px;
                    box-shadow: 0 1px 4px rgba(15, 23, 42, 0.32);
                }
                .fmt-user-dot {
                    width: 14px;
                    height: 14px;
                    border-radius: 9999px;
                    background: #2563EB;
                    border: 2.5px solid #ffffff;
                    box-shadow: 0 0 0 6px rgba(37, 99, 235, 0.22);
                    box-sizing: border-box;
                }
                .leaflet-popup {
                    margin-bottom: 10px !important;
                }
                .leaflet-popup-content-wrapper {
                    border-radius: 12px !important;
                    padding: 0 !important;
                    background: #ffffff !important;
                    border: 1px solid #E2E8F0 !important;
                    box-shadow: 0 8px 22px rgba(15, 23, 42, 0.16) !important;
                    overflow: hidden !important;
                }
                .leaflet-popup-content {
                    margin: 0 !important;
                    padding: 8px 9px !important;
                    width: 184px !important;
                    max-width: 184px !important;
                    box-sizing: border-box !important;
                    overflow: hidden !important;
                }
                .leaflet-popup-tip-container {
                    width: 20px !important;
                    height: 9px !important;
                    margin-left: -10px !important;
                    margin-top: -1px !important;
                    overflow: hidden !important;
                    pointer-events: none !important;
                }
                .leaflet-popup-tip {
                    width: 10px !important;
                    height: 10px !important;
                    margin: -5px auto 0 !important;
                    background: #ffffff !important;
                    border: 1px solid #E2E8F0 !important;
                    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.10) !important;
                    transform: rotate(45deg) !important;
                }
            `;
      document.head.appendChild(style);
    }

    const existing = document.getElementById(
      "findmything-leaflet-js",
    ) as HTMLScriptElement | null;
    if (existing) {
      const timer = setInterval(() => {
        if ((window as any).L?.map) {
          clearInterval(timer);
          resolve(true);
        }
      }, 120);
      setTimeout(() => {
        clearInterval(timer);
        resolve(Boolean((window as any).L?.map));
      }, 7000);
      return;
    }

    const script = document.createElement("script");
    script.id = "findmything-leaflet-js";
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.async = true;
    script.onload = () => resolve(Boolean((window as any).L?.map));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

function escapeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function distApproxMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = (lat2 - lat1) * 111000;
  const dLon = (lon2 - lon1) * 111000 * Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

export default function LiveMapCanvas({
  pins,
  selectedId,
  onSelectPin,
  onOpenPin,
  userCoords,
  height = 360,
  borderRadius = 24,
  bottomInset = 0,
  radiusLabel = "Live Nearby Map",
  circleRadiusMeters = 1000,
  onRecenter,
  onMapPress,
  showSequentialTooltip = true,
}: LiveMapCanvasProps) {
  const { colors } = useTheme();
  const mapHostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const layerGroupRef = useRef<any>(null);
  const markerMapRef = useRef<Map<string, any>>(new Map());
  const hasFramedUserRef = useRef(false);
  const [leafletReady, setLeafletReady] = useState(false);

  // One-by-one active tooltip state
  const [cycleIndex, setCycleIndex] = useState(0);
  const [manualPinId, setManualPinId] = useState<string | null>(null);
  const [tooltipDismissed, setTooltipDismissed] = useState(false);
  const [cycleStarted, setCycleStarted] = useState(false);
  const [userInteracted, setUserInteracted] = useState(false);
  const programmaticMoveUntilRef = useRef(0);
  const userInteractedRef = useRef(false);
  userInteractedRef.current = userInteracted;

  const onSelectRef = useRef(onSelectPin);
  const onOpenRef = useRef(onOpenPin);
  const onMapPressRef = useRef(onMapPress);
  const lastMarkerClickAtRef = useRef(0);
  onSelectRef.current = onSelectPin;
  onOpenRef.current = onOpenPin;
  onMapPressRef.current = onMapPress;

  // Prefer cycling pins within ~1 km of user when any exist; otherwise cycle all pins
  const cyclePins = useMemo(() => {
    if (!userCoords) return pins;
    const within1Km = pins.filter(
      (p) =>
        distApproxMeters(
          userCoords.latitude,
          userCoords.longitude,
          p.latitude,
          p.longitude,
        ) <= 1200,
    );
    return within1Km.length > 0 ? within1Km : pins;
  }, [pins, userCoords?.latitude, userCoords?.longitude]);

  useEffect(() => {
    if (selectedId) {
      setManualPinId(selectedId);
      setTooltipDismissed(false);
      setCycleStarted(true);
    }
  }, [selectedId]);

  useEffect(() => {
    if (
      !showSequentialTooltip ||
      cyclePins.length === 0 ||
      manualPinId ||
      tooltipDismissed ||
      userInteracted
    )
      return;
    // Brief pause on initial load so user sees their 1 km area before tooltips begin cycling
    const startDelay = cycleStarted ? 0 : 1200;
    let interval: ReturnType<typeof setInterval> | null = null;
    const starter = setTimeout(() => {
      setCycleStarted(true);
      interval = setInterval(() => {
        setCycleIndex((prev) => (prev + 1) % cyclePins.length);
      }, 4200);
    }, startDelay);
    return () => {
      clearTimeout(starter);
      if (interval) clearInterval(interval);
    };
  }, [showSequentialTooltip, cyclePins.length, manualPinId, tooltipDismissed, cycleStarted, userInteracted]);

  const activeTooltipPin = useMemo(() => {
    if (!pins.length || tooltipDismissed) return null;
    if (manualPinId) {
      return pins.find((p) => p.id === manualPinId) || pins[0];
    }
    if (!cycleStarted) return null;
    return cyclePins[cycleIndex % cyclePins.length] || null;
  }, [pins, cyclePins, manualPinId, cycleIndex, tooltipDismissed, cycleStarted]);

  // Helper: smoothly pan map so pin + popup dialogue sit cleanly inside the visible map slice
  const panPinIntoView = (map: any, lat: number, lng: number, insetBottom: number, zoom?: number) => {
    const L = (window as any).L;
    if (!L || !map) return;
    const targetZoom = typeof zoom === "number" ? zoom : Math.max(14, Math.min(16, map.getZoom() || 15));
    const size = map.getSize();
    if (!size || size.x <= 0 || size.y <= 0) {
      map.setView([lat, lng], targetZoom, { animate: true });
      return;
    }
    const visTop = 52;
    const visBottom = Math.max(20, insetBottom + 16);
    const visH = Math.max(110, size.y - visTop - visBottom);
    // Keep pin ~72% down inside visible slice so the ~108px popup above it is centered & unclipped
    const desiredPinY = visTop + Math.min(visH - 22, Math.max(Math.min(130, visH - 18), visH * 0.72));
    const desiredPinX = size.x * 0.46; // slight left bias so zoom controls on right don't cover popup
    const pinPt = map.project([lat, lng], targetZoom);
    const centerPt = L.point(
      pinPt.x + (size.x * 0.5 - desiredPinX),
      pinPt.y + (size.y * 0.5 - desiredPinY),
    );
    const targetLatLng = map.unproject(centerPt, targetZoom);
    programmaticMoveUntilRef.current = Date.now() + 750;
    map.setView(targetLatLng, targetZoom, { animate: true, duration: 0.45 });
  };

  // Helper: center map on user's current location showing ~1 km radius
  const centerOnUser1Km = (map: any, coords: { latitude: number; longitude: number }, insetBottom: number) => {
    const L = (window as any).L;
    if (!L || !map) return;
    const size = map.getSize();
    const zoom1Km = size && size.y - insetBottom < 340 ? 14 : 15;
    programmaticMoveUntilRef.current = Date.now() + 750;
    if (!size || size.x <= 0 || size.y <= 0) {
      map.setView([coords.latitude, coords.longitude], zoom1Km);
      return;
    }
    const visTop = 52;
    const visBottom = Math.max(20, insetBottom + 16);
    const desiredY = visTop + Math.max(60, (size.y - visTop - visBottom) * 0.5);
    const userPt = map.project([coords.latitude, coords.longitude], zoom1Km);
    const centerPt = L.point(userPt.x, userPt.y + (size.y * 0.5 - desiredY));
    map.setView(map.unproject(centerPt, zoom1Km), zoom1Km, { animate: hasFramedUserRef.current });
  };

  useEffect(() => {
    let mounted = true;
    let resizeObserver: ResizeObserver | null = null;
    loadLeaflet().then((ok) => {
      if (!mounted || !ok || !mapHostRef.current) return;
      const L = (window as any).L;
      if (!mapRef.current) {
        const startLat = userCoords?.latitude ?? pins[0]?.latitude ?? 13.0827;
        const startLng = userCoords?.longitude ?? pins[0]?.longitude ?? 80.2707;
        const map = L.map(mapHostRef.current, {
          zoomControl: false,
          attributionControl: false,
        }).setView([startLat, startLng], 15);

        const voyager = L.tileLayer(CARTO_VOYAGER_TILE_URL, {
          maxZoom: 19,
        });
        let osmFallbackAdded = false;
        voyager.on("tileerror", () => {
          if (osmFallbackAdded) return;
          osmFallbackAdded = true;
          L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 19,
          }).addTo(map);
        });
        voyager.addTo(map);

        layerGroupRef.current = L.layerGroup().addTo(map);
        const pauseAutoFollow = () => {
          if (Date.now() < programmaticMoveUntilRef.current) return;
          setUserInteracted(true);
        };
        map.on("dragstart", pauseAutoFollow);
        map.on("zoomstart", pauseAutoFollow);
        map.on("click", () => {
          if (Date.now() - lastMarkerClickAtRef.current < 260) return;
          onMapPressRef.current?.();
        });
        mapRef.current = map;
        setTimeout(() => map.invalidateSize(), 150);
      }
      if (typeof ResizeObserver !== "undefined" && mapHostRef.current) {
        resizeObserver = new ResizeObserver(() => {
          mapRef.current?.invalidateSize({ animate: false });
        });
        resizeObserver.observe(mapHostRef.current);
      }
      setLeafletReady(true);
    });
    return () => {
      mounted = false;
      resizeObserver?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!leafletReady || !mapRef.current) return;
    const t = setTimeout(() => {
      mapRef.current?.invalidateSize({ animate: false });
    }, 80);
    return () => clearTimeout(t);
  }, [height, bottomInset, leafletReady]);

  useEffect(() => {
    if (!leafletReady || !mapRef.current || !layerGroupRef.current) return;
    const L = (window as any).L;
    const layer = layerGroupRef.current;
    const map = mapRef.current;
    layer.clearLayers();
    markerMapRef.current.clear();

    const boundsPoints: [number, number][] = [];

    if (userCoords) {
      boundsPoints.push([userCoords.latitude, userCoords.longitude]);
      L.circle([userCoords.latitude, userCoords.longitude], {
        radius: circleRadiusMeters,
        color: "#2563EB",
        weight: 1.5,
        opacity: 0.45,
        fillColor: "#2563EB",
        fillOpacity: 0.06,
        interactive: false,
      }).addTo(layer);
      const radiusHint = circleRadiusMeters >= 1000 ? `${circleRadiusMeters / 1000} km` : `${circleRadiusMeters} m`;
      const userIcon = L.divIcon({
        className: "fmt-marker-icon",
        html: `<div class="fmt-user-dot" title="Your Location (${radiusHint} ring)"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      });
      L.marker([userCoords.latitude, userCoords.longitude], {
        icon: userIcon,
        zIndexOffset: 900,
      }).addTo(layer);
    }

    pins.forEach((pin) => {
      const isSelected = activeTooltipPin?.id === pin.id;
      const bg =
        pin.kind === "FOUND"
          ? "#2563EB"
          : pin.cashPrize
            ? "#B45309"
            : "#DC2626";
      const rawName = (pin.title || (pin.kind === "FOUND" ? "Found" : "Lost")).trim();
      const badgeLabel =
        rawName.length > 14 ? `${rawName.slice(0, 13)}…` : rawName;

      const dialogueHtml = (labelText: string, accent: string, isActive: boolean, small?: boolean) => {
        const bubbleStyle = isActive
          ? `background:${accent};border-color:#FFFFFF;color:#FFFFFF;`
          : `background:rgba(255,255,255,0.97);border-color:${accent}55;color:#0F172A;${small ? "font-size:8px;padding:2px 6px 2px 4.5px;gap:3px;" : ""}`;
        const tailOuterColor = isActive ? "#FFFFFF" : `${accent}66`;
        const tailInnerColor = isActive ? accent : "#FFFFFF";
        const dotColor = isActive ? "#FFFFFF" : accent;
        return `
        <div class="fmt-pin-wrap ${isActive ? "active" : ""}">
          <div class="fmt-pin-bubble" style="${bubbleStyle}">
            <span class="fmt-pin-status" style="background:${dotColor};"></span>
            <span class="fmt-pin-label">${escapeHtml(labelText)}</span>
          </div>
          <div class="fmt-pin-tail" style="border-top-color:${tailOuterColor};">
            <div class="fmt-pin-tail-inner" style="border-top-color:${tailInnerColor};"></div>
          </div>
          <div class="fmt-pin-dot" style="background:${accent};"></div>
        </div>
      `;
      };

      const icon = L.divIcon({
        className: "fmt-marker-icon",
        html: dialogueHtml(badgeLabel, bg, isSelected),
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([pin.latitude, pin.longitude], {
        icon,
        zIndexOffset: isSelected ? 800 : 300,
      }).addTo(layer);

      marker.on("click", () => {
        lastMarkerClickAtRef.current = Date.now();
        setManualPinId(pin.id);
        setTooltipDismissed(false);
        setCycleStarted(true);
        onSelectRef.current?.(pin);
      });

      markerMapRef.current.set(pin.id, marker);
      boundsPoints.push([pin.latitude, pin.longitude]);

      // Optional distinct reporter location marker when significantly different from item pin
      if (
        typeof pin.reporterLatitude === "number" &&
        typeof pin.reporterLongitude === "number" &&
        distApproxMeters(
          pin.latitude,
          pin.longitude,
          pin.reporterLatitude,
          pin.reporterLongitude,
        ) > 180
      ) {
        const repIcon = L.divIcon({
          className: "fmt-marker-icon",
          html: dialogueHtml("Reporter", "#047857", false, true),
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });
        const repMarker = L.marker(
          [pin.reporterLatitude, pin.reporterLongitude],
          { icon: repIcon },
        ).addTo(layer);
        repMarker.on("click", () => {
          lastMarkerClickAtRef.current = Date.now();
          setManualPinId(pin.id);
          setTooltipDismissed(false);
          setCycleStarted(true);
          onSelectRef.current?.(pin);
        });
      }
    });

    // Default zoom to user's current location (~1 km radius) before cycling begins
    if (!manualPinId && !hasFramedUserRef.current && !userInteractedRef.current) {
      if (userCoords) {
        centerOnUser1Km(map, userCoords, bottomInset);
        hasFramedUserRef.current = true;
      } else if (boundsPoints.length === 1) {
        panPinIntoView(map, boundsPoints[0][0], boundsPoints[0][1], bottomInset, 15);
        hasFramedUserRef.current = true;
      } else if (boundsPoints.length > 1) {
        map.fitBounds(L.latLngBounds(boundsPoints), {
          paddingTopLeft: [32, 56],
          paddingBottomRight: [32, Math.max(36, bottomInset + 32)],
          maxZoom: 15,
        });
        hasFramedUserRef.current = true;
      }
    }
  }, [pins, userCoords?.latitude, userCoords?.longitude, bottomInset, leafletReady, activeTooltipPin?.id, circleRadiusMeters]);

  // Sync active marker popup one-by-one (close old, open current, auto-pan fully visible!)
  useEffect(() => {
    if (!leafletReady || !mapRef.current) return;
    const L = (window as any).L;
    const map = mapRef.current;
    map.closePopup();
    if (!activeTooltipPin) return;

    const marker = markerMapRef.current.get(activeTooltipPin.id);
    if (!marker) return;

    const isFound = activeTooltipPin.kind === "FOUND";
    const tagText = activeTooltipPin.cashPrize
      ? `${escapeHtml(activeTooltipPin.cashPrize)} Reward`
      : isFound
        ? "Found Item"
        : "Lost Alert";
    const tagBg = activeTooltipPin.cashPrize
      ? "#FEF3C7"
      : isFound
        ? "#EFF6FF"
        : "#FEE2E2";
    const tagColor = activeTooltipPin.cashPrize
      ? "#78350F"
      : isFound
        ? "#1D4ED8"
        : "#991B1B";
    const descRaw = (activeTooltipPin.subtitle || activeTooltipPin.location || "").trim();
    const desc = escapeHtml(descRaw.length > 68 ? `${descRaw.slice(0, 67)}…` : descRaw);

    const container = document.createElement("div");
    container.style.cssText = 'font-family:"Plus Jakarta Sans",-apple-system,sans-serif;width:100%;box-sizing:border-box;overflow:hidden;';
    container.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:2px;min-width:0;">
                <span style="background:${tagBg};color:${tagColor};padding:1.5px 6px;border-radius:9999px;font-size:8.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:136px;">${tagText}</span>
                <button type="button" data-action="close" aria-label="Close" style="border:none;background:transparent;color:#64748B;font-size:14px;line-height:1;cursor:pointer;padding:0 2px;flex-shrink:0;">×</button>
            </div>
            <div style="font-size:11px;font-weight:700;color:#0F172A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3;">${escapeHtml(activeTooltipPin.title)}</div>
            <div style="font-size:9.5px;color:#475569;margin-top:1px;line-height:1.3;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${desc}</div>
            <button type="button" data-action="more" style="margin-top:5px;width:100%;border:none;border-radius:9999px;background:#2563EB;color:#FFFFFF;font-size:9.5px;font-weight:700;padding:4px 8px;cursor:pointer;display:block;box-sizing:border-box;">View More →</button>
        `;

    L?.DomEvent?.disableClickPropagation?.(container);
    L?.DomEvent?.disableScrollPropagation?.(container);

    const closeBtn = container.querySelector('[data-action="close"]');
    const moreBtn = container.querySelector('[data-action="more"]');
    closeBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      setManualPinId(null);
      setTooltipDismissed(true);
      map.closePopup();
    });
    moreBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      onOpenRef.current?.(activeTooltipPin);
      onSelectRef.current?.(activeTooltipPin);
    });

    marker
      .bindPopup(container, {
        closeButton: false,
        autoPan: false,
        offset: [0, -24],
        maxWidth: 184,
        minWidth: 184,
      })
      .openPopup();

    // Smoothly move map so the active dialogue box stays completely visible in the open area
    // (Skip auto-pan if the user manually interacted with the map and didn't tap a pin)
    if (!userInteractedRef.current || manualPinId) {
      panPinIntoView(map, activeTooltipPin.latitude, activeTooltipPin.longitude, bottomInset);
    }
  }, [activeTooltipPin?.id, leafletReady, bottomInset]);

  return (
    <View
      style={[
        styles.container,
        {
          height,
          borderRadius,
          backgroundColor: colors.surfaceContainer,
          borderColor: colors.border,
        },
      ]}
    >
      <div
        ref={mapHostRef}
        style={{ width: "100%", height: "100%", zIndex: 1 }}
      />

      {/* Floating Status Pill */}
      <View style={styles.topRow} pointerEvents="box-none">
        <View style={[styles.statusPill, { backgroundColor: colors.surface }]}>
          <View
            style={[styles.statusDot, { backgroundColor: colors.secondary }]}
          />
          <Text
            style={[styles.statusText, { color: colors.text }]}
            numberOfLines={1}
          >
            {radiusLabel}
          </Text>
        </View>
      </View>

      {/* Map Controls */}
      <View style={styles.controlsCol}>
        <View
          style={[
            styles.zoomBox,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <TouchableOpacity
            style={[styles.zoomBtn, { borderBottomColor: colors.border }]}
            onPress={() => mapRef.current?.zoomIn()}
          >
            <Plus size={17} color={colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.zoomBtn}
            onPress={() => mapRef.current?.zoomOut()}
          >
            <Minus size={17} color={colors.text} />
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          style={[
            styles.recenterBtn,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
          onPress={() => {
            setManualPinId(null);
            setTooltipDismissed(false);
            setCycleStarted(false);
            setUserInteracted(false);
            if (mapRef.current && userCoords) {
              centerOnUser1Km(mapRef.current, userCoords, bottomInset);
            }
            onRecenter?.();
          }}
        >
          <Crosshair size={17} color={colors.primary} />
        </TouchableOpacity>
      </View>

      {/* Fallback compact tooltip overlay if Leaflet is still loading */}
      {!leafletReady && activeTooltipPin && (
        <View
          style={[
            styles.fallbackTooltip,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <View style={{ flex: 1 }}>
            <Text
              style={[styles.ttTitle, { color: colors.text }]}
              numberOfLines={1}
            >
              {activeTooltipPin.title}
            </Text>
            <Text
              style={[styles.ttDesc, { color: colors.textSecondary }]}
              numberOfLines={2}
            >
              {activeTooltipPin.subtitle}
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.ttMoreBtn, { backgroundColor: colors.primary }]}
            onPress={() => onOpenPin?.(activeTooltipPin)}
          >
            <Text style={styles.ttMoreText}>View More</Text>
            <ArrowRight size={13} color="#FFFFFF" />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setTooltipDismissed(true)}
            style={{ padding: 4 }}
          >
            <X size={15} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    overflow: "hidden",
    position: "relative",
    borderWidth: 1,
  },
  topRow: {
    position: "absolute",
    top: 12,
    left: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    zIndex: 20,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 9999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 12,
    fontWeight: "600",
  },
  controlsCol: {
    position: "absolute",
    right: 12,
    top: 12,
    gap: 8,
    alignItems: "center",
    zIndex: 20,
  },
  zoomBox: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
  },
  zoomBtn: {
    width: 36,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: "transparent",
  },
  recenterBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
  },
  fallbackTooltip: {
    position: "absolute",
    bottom: 28,
    left: 14,
    right: 14,
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    zIndex: 25,
  },
  ttTitle: {
    fontSize: 13.5,
    fontWeight: "700",
  },
  ttDesc: {
    fontSize: 12,
    marginTop: 2,
  },
  ttMoreBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 9999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  ttMoreText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
});
