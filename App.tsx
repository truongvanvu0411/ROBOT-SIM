import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, TransformControls, Grid, useCursor, Text } from '@react-three/drei';
import { Physics, usePlane, useBox, useSphere, useCylinder, useCompoundBody } from '@react-three/cannon';
import * as THREE from 'three';
import { GoogleGenAI } from "@google/genai";
import Robot from './components/Robot';
import { v4 as uuidv4 } from 'uuid';

// --- Types ---
export type ObjectType = 'cube' | 'sphere' | 'cylinder' | 'fence';

// Factory-appropriate materials
export type MaterialType = 'metal' | 'wood' | 'glass' | 'plastic' | 'rubber' | 'concrete' | 'cardboard';

// Material properties for physics and visuals
export const MATERIAL_PROPERTIES: Record<MaterialType, {
    density: number;      // kg/m³
    friction: number;     // physics friction
    restitution: number;  // bounciness
    roughness: number;    // visual roughness
    metalness: number;    // visual metalness
    displayName: string;  // UI display name
    soundType: 'hard' | 'soft' | 'hollow';  // collision sound category
}> = {
    metal: { density: 7800, friction: 0.4, restitution: 0.1, roughness: 0.3, metalness: 0.9, displayName: 'Metal', soundType: 'hard' },
    wood: { density: 700, friction: 0.6, restitution: 0.05, roughness: 0.8, metalness: 0.0, displayName: 'Wood', soundType: 'hard' },
    glass: { density: 2500, friction: 0.3, restitution: 0.02, roughness: 0.1, metalness: 0.0, displayName: 'Glass', soundType: 'hard' },
    plastic: { density: 1200, friction: 0.5, restitution: 0.15, roughness: 0.5, metalness: 0.1, displayName: 'Plastic', soundType: 'hollow' },
    rubber: { density: 1100, friction: 0.9, restitution: 0.6, roughness: 0.9, metalness: 0.0, displayName: 'Rubber', soundType: 'soft' },
    concrete: { density: 2400, friction: 0.7, restitution: 0.02, roughness: 0.95, metalness: 0.0, displayName: 'Concrete', soundType: 'hard' },
    cardboard: { density: 200, friction: 0.5, restitution: 0.1, roughness: 0.85, metalness: 0.0, displayName: 'Cardboard', soundType: 'hollow' },
};

export interface WorldObject {
    id: string;
    type: ObjectType;
    position: [number, number, number];
    rotation: [number, number, number];
    scale: [number, number, number];
    color: string;
    name: string;
    material: MaterialType;
    customMass?: number;  // Override auto-calculated mass (kg)
}

export interface RobotState {
    basePosition: [number, number, number];
    targetPosition: [number, number, number];
    gripperWidth: number;
    holdingObjectId: string | null;
}

// Helper: Calculate volume based on object type and scale
const calculateVolume = (type: ObjectType, scale: [number, number, number]): number => {
    switch (type) {
        case 'cube':
            return scale[0] * scale[1] * scale[2];
        case 'sphere':
            const radius = 0.5 * scale[0];
            return (4 / 3) * Math.PI * Math.pow(radius, 3);
        case 'cylinder':
            const r = 0.5 * scale[0];
            const h = scale[1];
            return Math.PI * r * r * h;
        case 'fence':
            // Approximate: 4 walls
            const thickness = 0.1;
            const length = 1.0;
            const height = 0.5;
            return 4 * (length * height * thickness) * scale[0] * scale[1] * scale[2];
        default:
            return 1;
    }
};

// Helper: Calculate mass from material and volume (returns kg)
const calculateMass = (obj: WorldObject): number => {
    if (obj.customMass !== undefined) return obj.customMass;
    const volume = calculateVolume(obj.type, obj.scale);
    const density = MATERIAL_PROPERTIES[obj.material].density;
    // Scale down for game feel (real density would be too heavy)
    return Math.max(0.1, (volume * density) / 1000);
};

// --- Collision Sound System (Natural Sounds) ---
class CollisionSoundManager {
    private audioContext: AudioContext | null = null;
    private lastPlayTime: number = 0;
    private minInterval: number = 80; // Minimum ms between sounds

    private getAudioContext(): AudioContext {
        if (!this.audioContext) {
            this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        return this.audioContext;
    }

    // Create noise buffer for natural impact sounds
    private createNoiseBuffer(ctx: AudioContext, duration: number): AudioBuffer {
        const sampleRate = ctx.sampleRate;
        const bufferSize = sampleRate * duration;
        const buffer = ctx.createBuffer(1, bufferSize, sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
            data[i] = Math.random() * 2 - 1;
        }
        return buffer;
    }

    playCollisionSound(soundType: 'hard' | 'soft' | 'hollow', velocity: number = 1) {
        const now = Date.now();
        if (now - this.lastPlayTime < this.minInterval) return;
        this.lastPlayTime = now;

        try {
            const ctx = this.getAudioContext();

            // Volume based on collision velocity (0.05 to 0.25 for subtle sounds)
            const volume = Math.min(0.25, Math.max(0.03, velocity * 0.06));
            const time = ctx.currentTime;

            switch (soundType) {
                case 'hard': {
                    // Wood/Concrete: Short thud with noise burst
                    // Layer 1: Low frequency thump
                    const osc1 = ctx.createOscillator();
                    const gain1 = ctx.createGain();
                    osc1.type = 'sine';
                    osc1.frequency.setValueAtTime(120 + Math.random() * 40, time);
                    osc1.frequency.exponentialRampToValueAtTime(60, time + 0.08);
                    gain1.gain.setValueAtTime(volume * 0.8, time);
                    gain1.gain.exponentialRampToValueAtTime(0.001, time + 0.12);
                    osc1.connect(gain1);
                    gain1.connect(ctx.destination);
                    osc1.start(time);
                    osc1.stop(time + 0.15);

                    // Layer 2: High frequency crack/click
                    const noise = ctx.createBufferSource();
                    noise.buffer = this.createNoiseBuffer(ctx, 0.05);
                    const noiseGain = ctx.createGain();
                    const noiseFilter = ctx.createBiquadFilter();
                    noiseFilter.type = 'bandpass';
                    noiseFilter.frequency.value = 2000 + Math.random() * 1500;
                    noiseFilter.Q.value = 2;
                    noiseGain.gain.setValueAtTime(volume * 0.4, time);
                    noiseGain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);
                    noise.connect(noiseFilter);
                    noiseFilter.connect(noiseGain);
                    noiseGain.connect(ctx.destination);
                    noise.start(time);
                    break;
                }
                case 'soft': {
                    // Rubber/Soft material: Muffled thud
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    const filter = ctx.createBiquadFilter();

                    filter.type = 'lowpass';
                    filter.frequency.value = 400;
                    filter.Q.value = 1;

                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(80 + Math.random() * 30, time);
                    osc.frequency.exponentialRampToValueAtTime(40, time + 0.15);
                    gain.gain.setValueAtTime(volume * 0.6, time);
                    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.2);

                    osc.connect(filter);
                    filter.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(time);
                    osc.stop(time + 0.25);
                    break;
                }
                case 'hollow': {
                    // Plastic/Cardboard: Hollow knock with resonance
                    // Layer 1: Body tone
                    const osc1 = ctx.createOscillator();
                    const gain1 = ctx.createGain();
                    osc1.type = 'triangle';
                    osc1.frequency.setValueAtTime(250 + Math.random() * 100, time);
                    osc1.frequency.exponentialRampToValueAtTime(150, time + 0.06);
                    gain1.gain.setValueAtTime(volume * 0.5, time);
                    gain1.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
                    osc1.connect(gain1);
                    gain1.connect(ctx.destination);
                    osc1.start(time);
                    osc1.stop(time + 0.12);

                    // Layer 2: Hollow resonance
                    const osc2 = ctx.createOscillator();
                    const gain2 = ctx.createGain();
                    const filter = ctx.createBiquadFilter();
                    filter.type = 'bandpass';
                    filter.frequency.value = 800 + Math.random() * 400;
                    filter.Q.value = 8;

                    osc2.type = 'sawtooth';
                    osc2.frequency.setValueAtTime(180 + Math.random() * 80, time);
                    gain2.gain.setValueAtTime(volume * 0.2, time);
                    gain2.gain.exponentialRampToValueAtTime(0.001, time + 0.08);

                    osc2.connect(filter);
                    filter.connect(gain2);
                    gain2.connect(ctx.destination);
                    osc2.start(time);
                    osc2.stop(time + 0.1);
                    break;
                }
            }
        } catch (e) {
            // Silently fail if audio not supported
        }
    }
}

const collisionSoundManager = new CollisionSoundManager();

// --- Initial Data ---
const INITIAL_OBJECTS: WorldObject[] = [
    { id: '1', type: 'cube', position: [3, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#ef4444', name: 'Red Metal Box', material: 'metal' },
    { id: '2', type: 'sphere', position: [-3, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#3b82f6', name: 'Blue Plastic Ball', material: 'plastic' },
    { id: '3', type: 'cylinder', position: [0, 2, 4], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#8B4513', name: 'Wooden Drum', material: 'wood' },
    { id: '4', type: 'fence', position: [-2, 1, -2], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#6B7280', name: 'Metal Fence', material: 'metal' },
];

// --- Physics Components ---

const Floor = () => {
    const [ref] = usePlane(() => ({
        rotation: [-Math.PI / 2, 0, 0],
        position: [0, -0.01, 0],
        // High friction for floor ensures objects stop moving quickly when on ground
        material: { friction: 0.8, restitution: 0.01 }
    }));
    return (
        <mesh ref={ref as any} receiveShadow>
            <planeGeometry args={[100, 100]} />
            <meshStandardMaterial color="#1a1a1a" />
        </mesh>
    );
};

// Wrapper for TransformControls that disables OrbitControls when dragging
interface GizmoWrapperProps {
    object: React.RefObject<THREE.Object3D>;
    mode: 'translate' | 'rotate' | 'scale';
    onObjectChange: () => void;
}

const GizmoWrapper: React.FC<GizmoWrapperProps> = ({ object, mode, onObjectChange }) => {
    const { controls } = useThree();
    const transformRef = useRef<any>(null);

    useEffect(() => {
        const transform = transformRef.current;
        if (!transform) return;

        const handleDragStart = () => {
            if (controls) (controls as any).enabled = false;
        };
        const handleDragEnd = () => {
            if (controls) (controls as any).enabled = true;
            onObjectChange();
        };
        const handleChange = () => {
            onObjectChange();
        };

        transform.addEventListener('dragging-changed', (event: any) => {
            if (controls) (controls as any).enabled = !event.value;
            if (!event.value) onObjectChange(); // Call on drag end
        });
        transform.addEventListener('change', handleChange);

        return () => {
            transform.removeEventListener('dragging-changed', handleDragStart);
            transform.removeEventListener('change', handleChange);
        };
    }, [controls, onObjectChange]);

    return (
        <TransformControls
            ref={transformRef}
            object={object.current || undefined}
            mode={mode}
        />
    );
};

// Wrapper to handle shared logic for all physics objects
interface PhysicsObjectProps {
    obj: WorldObject;
    isSelected: boolean;
    isHeld: boolean;
    showGizmos: boolean;
    gizmoMode: 'translate' | 'rotate' | 'scale';
    onSelect: (id: string) => void;
    onUpdate: (id: string, updates: Partial<WorldObject>) => void;
    onRegister: (id: string, ref: THREE.Object3D | null) => void;
    onPositionUpdate: (id: string, position: [number, number, number]) => void;
    robotTarget: [number, number, number];
}

const PhysicsObject: React.FC<PhysicsObjectProps> = (props) => {
    // Determine which physics hook to use based on type
    switch (props.obj.type) {
        case 'cube': return <CubeObject {...props} />;
        case 'sphere': return <SphereObject {...props} />;
        case 'cylinder': return <CylinderObject {...props} />;
        case 'fence': return <FenceObject {...props} />;
        default: return <CubeObject {...props} />;
    }
};

const usePhysicsLogic = (
    api: any,
    ref: any,
    props: PhysicsObjectProps,
    geometryOffset: number = 0
) => {
    const { obj, isSelected, isHeld, onUpdate, robotTarget, showGizmos, onRegister, onPositionUpdate } = props;
    const [hovered, setHover] = useState(false);
    useCursor(hovered);

    // Register ref to parent
    useEffect(() => {
        if (ref.current) {
            onRegister(obj.id, ref.current);
        }
        return () => {
            onRegister(obj.id, null);
        };
    }, [ref, obj.id, onRegister]);

    // Subscribe to physics position updates for real-time tracking
    useEffect(() => {
        const unsubscribe = api.position?.subscribe((pos: [number, number, number]) => {
            onPositionUpdate(obj.id, pos);
        });
        return () => {
            unsubscribe?.();
        };
    }, [api, obj.id, onPositionUpdate]);

    // Sync React state to Physics on mount (or reset)
    useEffect(() => {
        api.position?.set(...obj.position);
        api.rotation?.set(...obj.rotation);
        // Reset velocity to prevent crazy flying on spawn
        api.velocity?.set(0, 0, 0);
        api.angularVelocity?.set(0, 0, 0);
    }, []); // Only on mount

    // Use ref for robotTarget to ensure latest value in useFrame
    const robotTargetRef = useRef(robotTarget);
    useEffect(() => { robotTargetRef.current = robotTarget; }, [robotTarget]);

    // Handle Kinematic State (Controlled by Robot or Gizmo)
    useEffect(() => {
        if (isHeld || (isSelected && showGizmos)) {
            api.type?.set('Kinematic');
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
            api.wakeUp?.();
        } else {
            api.type?.set('Dynamic');
            api.wakeUp?.(); // Ensure it falls if it was floating
        }
    }, [isHeld, isSelected, showGizmos, api]);

    // Sync mesh transform from React state when gizmo becomes active
    // This ensures mesh has correct initial values before TransformControls takes over
    useEffect(() => {
        if (isSelected && showGizmos && ref.current) {
            // Set mesh transform to match React state
            ref.current.scale.set(obj.scale[0], obj.scale[1], obj.scale[2]);
            ref.current.rotation.set(obj.rotation[0], obj.rotation[1], obj.rotation[2]);
            // Position is managed by physics, only sync if needed
            ref.current.position.set(obj.position[0], obj.position[1], obj.position[2]);
        }
    }, [isSelected, showGizmos]);

    // Loop - sync object position with gripper when held
    useFrame(() => {
        if (isHeld) {
            const target = robotTargetRef.current;
            // Sync physics body position
            api.position?.set(target[0], target[1], target[2]);
            api.rotation?.set(0, 0, 0);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);

            // ALSO sync mesh position directly for immediate visual feedback
            if (ref.current) {
                ref.current.position.set(target[0], target[1], target[2]);
                ref.current.rotation.set(0, 0, 0);
            }
        } else if (isSelected && showGizmos) {
            // When gizmo is active, DON'T sync in useFrame!
            // Let the gizmo have full control. Physics sync happens via handleGizmoChange.
            // Only kill velocities to prevent drifting
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        }
        // Dynamic mode: physics drives visual automatically
    });

    // Helper for Gizmo changes (called on every change, not just mouseUp)
    const handleGizmoChange = () => {
        if (ref.current) {
            // Get updated values from mesh
            const newPosition: [number, number, number] = [
                ref.current.position.x,
                ref.current.position.y,
                ref.current.position.z
            ];
            const newRotation: [number, number, number] = [
                ref.current.rotation.x,
                ref.current.rotation.y,
                ref.current.rotation.z
            ];
            const newScale: [number, number, number] = [
                ref.current.scale.x,
                ref.current.scale.y,
                ref.current.scale.z
            ];

            // Update React state with all properties
            onUpdate(obj.id, {
                position: newPosition,
                rotation: newRotation,
                scale: newScale
            });

            // Update physics body
            api.position?.set(newPosition[0], newPosition[1], newPosition[2]);
            api.rotation?.set(newRotation[0], newRotation[1], newRotation[2]);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        }
    };

    return { hovered, setHover, handleGizmoChange };
};

const CubeObject: React.FC<PhysicsObjectProps> = (props) => {
    const { obj, showGizmos, isSelected, onSelect, gizmoMode, onUpdate, onRegister, onPositionUpdate, isHeld, robotTarget } = props;
    const matProps = MATERIAL_PROPERTIES[obj.material];
    const mass = calculateMass(obj);

    // Physics args with collision margin
    const physicsArgs: [number, number, number] = [obj.scale[0] * 0.92, obj.scale[1] * 0.92, obj.scale[2] * 0.92];

    // SHADOW PHYSICS: Physics body on invisible group (physics engine controls this)
    const [physicsRef, api] = useBox(() => ({
        mass,
        args: physicsArgs,
        position: obj.position,
        rotation: obj.rotation,
        material: { friction: matProps.friction, restitution: matProps.restitution },
        linearDamping: 0.9,
        angularDamping: 0.95,
        sleepSpeedLimit: 0.1,
        sleepTimeLimit: 0.5,
        onCollide: (e) => {
            const velocity = e.contact?.impactVelocity || 0;
            if (velocity > 0.5) {
                collisionSoundManager.playCollisionSound(matProps.soundType, velocity);
            }
        }
    }), useRef<THREE.Group>(null));

    // VISUAL MESH: Separate ref for the visible mesh (we control this)
    const meshRef = useRef<THREE.Mesh>(null);

    // Store physics state for accurate sync (subscribed values)
    const physicsPosition = useRef<[number, number, number]>(obj.position);
    const physicsQuaternion = useRef<[number, number, number, number]>([0, 0, 0, 1]);

    useEffect(() => { api.args?.set(...physicsArgs); }, [obj.scale]);
    useEffect(() => { api.mass?.set(mass); }, [obj.material, obj.scale, obj.customMass]);

    // Register mesh for parent tracking
    useEffect(() => {
        if (meshRef.current) onRegister(obj.id, meshRef.current);
        return () => onRegister(obj.id, null);
    }, [obj.id, onRegister]);

    // Subscribe to physics position AND quaternion
    useEffect(() => {
        const unsubPos = api.position?.subscribe((pos: [number, number, number]) => {
            physicsPosition.current = pos;
            onPositionUpdate(obj.id, pos);
        });
        const unsubQuat = api.quaternion?.subscribe((quat: [number, number, number, number]) => {
            physicsQuaternion.current = quat;
        });
        return () => { unsubPos?.(); unsubQuat?.(); };
    }, [api, obj.id, onPositionUpdate]);

    // Use ref for robotTarget to ensure latest value in useFrame
    const robotTargetRef = useRef(robotTarget);
    useEffect(() => { robotTargetRef.current = robotTarget; }, [robotTarget]);

    // Kinematic when held or gizmo active
    const gizmoActive = isSelected && showGizmos;
    useEffect(() => {
        if (isHeld || gizmoActive) {
            api.type?.set('Kinematic');
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else {
            api.type?.set('Dynamic');
            api.wakeUp?.();
        }
    }, [isHeld, gizmoActive, api]);

    // MAIN SYNC LOOP: Manual sync between physics and visual
    useFrame(() => {
        if (!meshRef.current || !physicsRef.current) return;

        if (isHeld) {
            // GRIPPER MODE: Robot controls visual, visual drives physics
            const target = robotTargetRef.current;
            meshRef.current.position.set(target[0], target[1], target[2]);
            meshRef.current.rotation.set(0, 0, 0);
            // Sync physics to follow visual
            api.position?.set(target[0], target[1], target[2]);
            api.rotation?.set(0, 0, 0);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else if (gizmoActive) {
            // GIZMO MODE: TransformControls controls visual, visual drives physics
            // (Gizmo moves meshRef automatically, we just sync physics)
            api.position?.set(meshRef.current.position.x, meshRef.current.position.y, meshRef.current.position.z);
            api.rotation?.set(meshRef.current.rotation.x, meshRef.current.rotation.y, meshRef.current.rotation.z);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else {
            // DYNAMIC MODE: Use subscribed physics state (group ref doesn't have accurate values)
            const [px, py, pz] = physicsPosition.current;
            const [qx, qy, qz, qw] = physicsQuaternion.current;
            meshRef.current.position.set(px, py, pz);
            meshRef.current.quaternion.set(qx, qy, qz, qw);
        }
    });

    // Gizmo change handler - update React state
    const handleGizmoChange = useCallback(() => {
        if (meshRef.current) {
            const newPosition: [number, number, number] = [meshRef.current.position.x, meshRef.current.position.y, meshRef.current.position.z];
            const newRotation: [number, number, number] = [meshRef.current.rotation.x, meshRef.current.rotation.y, meshRef.current.rotation.z];
            const newScale: [number, number, number] = [meshRef.current.scale.x, meshRef.current.scale.y, meshRef.current.scale.z];
            onUpdate(obj.id, { position: newPosition, rotation: newRotation, scale: newScale });
        }
    }, [obj.id, onUpdate]);

    const [hovered, setHover] = useState(false);
    useCursor(hovered);

    return (
        <>
            {/* Invisible physics body */}
            <group ref={physicsRef as any} visible={false} />

            {/* Visible mesh - controlled by us */}
            {gizmoActive && <GizmoWrapper object={meshRef} mode={gizmoMode} onObjectChange={handleGizmoChange} />}
            <mesh
                ref={meshRef}
                position={obj.position}
                rotation={obj.rotation}
                scale={obj.scale}
                onClick={(e) => { e.stopPropagation(); onSelect(obj.id); }}
                onPointerOver={() => setHover(true)}
                onPointerOut={() => setHover(false)}
                castShadow receiveShadow
            >
                <boxGeometry args={[1, 1, 1]} />
                <meshStandardMaterial
                    color={obj.color}
                    roughness={matProps.roughness}
                    metalness={matProps.metalness}
                    transparent={obj.material === 'glass'}
                    opacity={obj.material === 'glass' ? 0.6 : 1}
                />
            </mesh>
        </>
    );
};

const SphereObject: React.FC<PhysicsObjectProps> = (props) => {
    const { obj, showGizmos, isSelected, onSelect, gizmoMode, onUpdate, onRegister, onPositionUpdate, isHeld, robotTarget } = props;
    const matProps = MATERIAL_PROPERTIES[obj.material];
    const mass = calculateMass(obj);
    const radius = 0.5 * obj.scale[0];
    const physicsRadius = radius * 0.92;

    // SHADOW PHYSICS: Physics body on invisible group
    const [physicsRef, api] = useSphere(() => ({
        mass,
        args: [physicsRadius],
        position: obj.position,
        rotation: obj.rotation,
        material: { friction: matProps.friction, restitution: matProps.restitution },
        linearDamping: 0.85,
        angularDamping: 0.9,
        sleepSpeedLimit: 0.1,
        sleepTimeLimit: 0.5,
        onCollide: (e) => {
            const velocity = e.contact?.impactVelocity || 0;
            if (velocity > 0.5) {
                collisionSoundManager.playCollisionSound(matProps.soundType, velocity);
            }
        }
    }), useRef<THREE.Group>(null));

    // VISUAL MESH: Separate ref for the visible mesh
    const meshRef = useRef<THREE.Mesh>(null);

    // Store physics state for accurate sync
    const physicsPosition = useRef<[number, number, number]>(obj.position);
    const physicsQuaternion = useRef<[number, number, number, number]>([0, 0, 0, 1]);

    useEffect(() => { api.args?.set(physicsRadius); }, [obj.scale]);
    useEffect(() => { api.mass?.set(mass); }, [obj.material, obj.scale, obj.customMass]);

    useEffect(() => {
        if (meshRef.current) onRegister(obj.id, meshRef.current);
        return () => onRegister(obj.id, null);
    }, [obj.id, onRegister]);

    // Subscribe to physics position AND quaternion
    useEffect(() => {
        const unsubPos = api.position?.subscribe((pos: [number, number, number]) => {
            physicsPosition.current = pos;
            onPositionUpdate(obj.id, pos);
        });
        const unsubQuat = api.quaternion?.subscribe((quat: [number, number, number, number]) => {
            physicsQuaternion.current = quat;
        });
        return () => { unsubPos?.(); unsubQuat?.(); };
    }, [api, obj.id, onPositionUpdate]);

    const robotTargetRef = useRef(robotTarget);
    useEffect(() => { robotTargetRef.current = robotTarget; }, [robotTarget]);

    const gizmoActive = isSelected && showGizmos;
    useEffect(() => {
        if (isHeld || gizmoActive) {
            api.type?.set('Kinematic');
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else {
            api.type?.set('Dynamic');
            api.wakeUp?.();
        }
    }, [isHeld, gizmoActive, api]);

    // MAIN SYNC LOOP
    useFrame(() => {
        if (!meshRef.current || !physicsRef.current) return;

        if (isHeld) {
            const target = robotTargetRef.current;
            meshRef.current.position.set(target[0], target[1], target[2]);
            meshRef.current.rotation.set(0, 0, 0);
            api.position?.set(target[0], target[1], target[2]);
            api.rotation?.set(0, 0, 0);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else if (gizmoActive) {
            api.position?.set(meshRef.current.position.x, meshRef.current.position.y, meshRef.current.position.z);
            api.rotation?.set(meshRef.current.rotation.x, meshRef.current.rotation.y, meshRef.current.rotation.z);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else {
            const [px, py, pz] = physicsPosition.current;
            const [qx, qy, qz, qw] = physicsQuaternion.current;
            meshRef.current.position.set(px, py, pz);
            meshRef.current.quaternion.set(qx, qy, qz, qw);
        }
    });

    const handleGizmoChange = useCallback(() => {
        if (meshRef.current) {
            const newPosition: [number, number, number] = [meshRef.current.position.x, meshRef.current.position.y, meshRef.current.position.z];
            const newRotation: [number, number, number] = [meshRef.current.rotation.x, meshRef.current.rotation.y, meshRef.current.rotation.z];
            const newScale: [number, number, number] = [meshRef.current.scale.x, meshRef.current.scale.y, meshRef.current.scale.z];
            onUpdate(obj.id, { position: newPosition, rotation: newRotation, scale: newScale });
        }
    }, [obj.id, onUpdate]);

    const [hovered, setHover] = useState(false);
    useCursor(hovered);

    return (
        <>
            <group ref={physicsRef as any} visible={false} />
            {gizmoActive && <GizmoWrapper object={meshRef} mode={gizmoMode} onObjectChange={handleGizmoChange} />}
            <mesh
                ref={meshRef}
                position={obj.position}
                rotation={obj.rotation}
                scale={obj.scale}
                onClick={(e) => { e.stopPropagation(); onSelect(obj.id); }}
                onPointerOver={() => setHover(true)}
                onPointerOut={() => setHover(false)}
                castShadow receiveShadow
            >
                <sphereGeometry args={[0.5, 32, 32]} />
                <meshStandardMaterial
                    color={obj.color}
                    roughness={matProps.roughness}
                    metalness={matProps.metalness}
                    transparent={obj.material === 'glass'}
                    opacity={obj.material === 'glass' ? 0.6 : 1}
                />
            </mesh>
        </>
    );
};

const CylinderObject: React.FC<PhysicsObjectProps> = (props) => {
    const { obj, showGizmos, isSelected, onSelect, gizmoMode, onUpdate, onRegister, onPositionUpdate, isHeld, robotTarget } = props;
    const matProps = MATERIAL_PROPERTIES[obj.material];
    const mass = calculateMass(obj);
    const r = 0.5 * obj.scale[0];
    const h = 1 * obj.scale[1];
    const phyR = r * 0.92;
    const phyH = h * 0.92;

    // SHADOW PHYSICS: Physics body on invisible group
    const [physicsRef, api] = useCylinder(() => ({
        mass,
        args: [phyR, phyR, phyH, 16],
        position: obj.position,
        rotation: obj.rotation,
        material: { friction: matProps.friction, restitution: matProps.restitution },
        linearDamping: 0.9,
        angularDamping: 0.95,
        sleepSpeedLimit: 0.1,
        sleepTimeLimit: 0.5,
        onCollide: (e) => {
            const velocity = e.contact?.impactVelocity || 0;
            if (velocity > 0.5) {
                collisionSoundManager.playCollisionSound(matProps.soundType, velocity);
            }
        }
    }), useRef<THREE.Group>(null));

    // VISUAL MESH: Separate ref for the visible mesh
    const meshRef = useRef<THREE.Mesh>(null);

    // Store physics state for accurate sync
    const physicsPosition = useRef<[number, number, number]>(obj.position);
    const physicsQuaternion = useRef<[number, number, number, number]>([0, 0, 0, 1]);

    useEffect(() => { api.args?.set(phyR, phyR, phyH, 16); }, [obj.scale]);
    useEffect(() => { api.mass?.set(mass); }, [obj.material, obj.scale, obj.customMass]);

    useEffect(() => {
        if (meshRef.current) onRegister(obj.id, meshRef.current);
        return () => onRegister(obj.id, null);
    }, [obj.id, onRegister]);

    // Subscribe to physics position AND quaternion
    useEffect(() => {
        const unsubPos = api.position?.subscribe((pos: [number, number, number]) => {
            physicsPosition.current = pos;
            onPositionUpdate(obj.id, pos);
        });
        const unsubQuat = api.quaternion?.subscribe((quat: [number, number, number, number]) => {
            physicsQuaternion.current = quat;
        });
        return () => { unsubPos?.(); unsubQuat?.(); };
    }, [api, obj.id, onPositionUpdate]);

    const robotTargetRef = useRef(robotTarget);
    useEffect(() => { robotTargetRef.current = robotTarget; }, [robotTarget]);

    const gizmoActive = isSelected && showGizmos;
    useEffect(() => {
        if (isHeld || gizmoActive) {
            api.type?.set('Kinematic');
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else {
            api.type?.set('Dynamic');
            api.wakeUp?.();
        }
    }, [isHeld, gizmoActive, api]);

    // MAIN SYNC LOOP
    useFrame(() => {
        if (!meshRef.current || !physicsRef.current) return;

        if (isHeld) {
            const target = robotTargetRef.current;
            meshRef.current.position.set(target[0], target[1], target[2]);
            meshRef.current.rotation.set(0, 0, 0);
            api.position?.set(target[0], target[1], target[2]);
            api.rotation?.set(0, 0, 0);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else if (gizmoActive) {
            api.position?.set(meshRef.current.position.x, meshRef.current.position.y, meshRef.current.position.z);
            api.rotation?.set(meshRef.current.rotation.x, meshRef.current.rotation.y, meshRef.current.rotation.z);
            api.velocity?.set(0, 0, 0);
            api.angularVelocity?.set(0, 0, 0);
        } else {
            const [px, py, pz] = physicsPosition.current;
            const [qx, qy, qz, qw] = physicsQuaternion.current;
            meshRef.current.position.set(px, py, pz);
            meshRef.current.quaternion.set(qx, qy, qz, qw);
        }
    });

    const handleGizmoChange = useCallback(() => {
        if (meshRef.current) {
            const newPosition: [number, number, number] = [meshRef.current.position.x, meshRef.current.position.y, meshRef.current.position.z];
            const newRotation: [number, number, number] = [meshRef.current.rotation.x, meshRef.current.rotation.y, meshRef.current.rotation.z];
            const newScale: [number, number, number] = [meshRef.current.scale.x, meshRef.current.scale.y, meshRef.current.scale.z];
            onUpdate(obj.id, { position: newPosition, rotation: newRotation, scale: newScale });
        }
    }, [obj.id, onUpdate]);

    const [hovered, setHover] = useState(false);
    useCursor(hovered);

    return (
        <>
            <group ref={physicsRef as any} visible={false} />
            {gizmoActive && <GizmoWrapper object={meshRef} mode={gizmoMode} onObjectChange={handleGizmoChange} />}
            <mesh
                ref={meshRef}
                position={obj.position}
                rotation={obj.rotation}
                scale={obj.scale}
                onClick={(e) => { e.stopPropagation(); onSelect(obj.id); }}
                onPointerOver={() => setHover(true)}
                onPointerOut={() => setHover(false)}
                castShadow receiveShadow
            >
                <cylinderGeometry args={[0.5, 0.5, 1, 32]} />
                <meshStandardMaterial
                    color={obj.color}
                    roughness={matProps.roughness}
                    metalness={matProps.metalness}
                    transparent={obj.material === 'glass'}
                    opacity={obj.material === 'glass' ? 0.6 : 1}
                />
            </mesh>
        </>
    );
};

const FenceObject: React.FC<PhysicsObjectProps> = (props) => {
    const { obj, showGizmos, isSelected, onSelect, gizmoMode } = props;
    const matProps = MATERIAL_PROPERTIES[obj.material];
    const mass = calculateMass(obj);

    const thickness = 0.1;
    const length = 1.0;
    const height = 0.5;
    const offset = (length - thickness) / 2;

    const sx = obj.scale[0];
    const sy = obj.scale[1];
    const sz = obj.scale[2];

    const wallLong = [length * sx, height * sy, thickness * sz] as [number, number, number];
    const offZ = (offset * sz);
    const offX = (offset * sx);

    // Apply margin to fence walls too (0.92 for better collision)
    const halfWallLong = wallLong.map(v => v * 0.5 * 0.92) as [number, number, number];

    const [ref, api] = useCompoundBody(() => ({
        mass,
        shapes: [
            { type: 'Box', args: halfWallLong, position: [0, 0, offZ] },
            { type: 'Box', args: halfWallLong, position: [0, 0, -offZ] },
            { type: 'Box', args: halfWallLong, position: [-offX, 0, 0], rotation: [0, Math.PI / 2, 0] },
            { type: 'Box', args: halfWallLong, position: [offX, 0, 0], rotation: [0, Math.PI / 2, 0] },
        ],
        position: obj.position,
        material: { friction: matProps.friction, restitution: matProps.restitution },
        linearDamping: 0.9,
        angularDamping: 0.95,
        sleepSpeedLimit: 0.1,
        sleepTimeLimit: 0.5
    }), useRef<THREE.Group>(null));

    useEffect(() => { api.mass?.set(mass); }, [obj.material, obj.scale, obj.customMass]);

    const { hovered, setHover, handleGizmoChange } = usePhysicsLogic(api, ref, props, 0.25 * sy);

    const Material = (
        <meshStandardMaterial
            color={obj.color}
            roughness={matProps.roughness}
            metalness={matProps.metalness}
            transparent={obj.material === 'glass'}
            opacity={obj.material === 'glass' ? 0.6 : 1}
        />
    );

    return (
        <>
            {isSelected && showGizmos && <GizmoWrapper object={ref} mode={gizmoMode} onObjectChange={handleGizmoChange} />}
            <group
                ref={ref as any}
                onClick={(e) => { e.stopPropagation(); onSelect(obj.id); }}
                onPointerOver={() => setHover(true)}
                onPointerOut={() => setHover(false)}
            >
                {/* Visuals */}
                <mesh position={[0, 0, offZ]} scale={[sx, sy, sz]}>
                    <boxGeometry args={[length, height, thickness]} />
                    {Material}
                </mesh>
                <mesh position={[0, 0, -offZ]} scale={[sx, sy, sz]}>
                    <boxGeometry args={[length, height, thickness]} />
                    {Material}
                </mesh>
                <mesh position={[-offX, 0, 0]} rotation={[0, Math.PI / 2, 0]} scale={[sx, sy, sz]}>
                    <boxGeometry args={[length, height, thickness]} />
                    {Material}
                </mesh>
                <mesh position={[offX, 0, 0]} rotation={[0, Math.PI / 2, 0]} scale={[sx, sy, sz]}>
                    <boxGeometry args={[length, height, thickness]} />
                    {Material}
                </mesh>
            </group>
        </>
    );
};


// --- Main App Component ---

export default function App() {
    const [objects, setObjects] = useState<WorldObject[]>(INITIAL_OBJECTS);
    const [selectedId, setSelectedId] = useState<string | null>(null);

    // App Settings State
    const [showGizmos, setShowGizmos] = useState(true);
    const [gizmoMode, setGizmoMode] = useState<'translate' | 'rotate' | 'scale'>('translate');
    const [lightConfig, setLightConfig] = useState({
        position: [10, 15, 8] as [number, number, number],
        intensity: 1.5
    });

    const [robotState, setRobotState] = useState<RobotState>({
        basePosition: [0, 0, 0],
        targetPosition: [2, 2, 0],
        gripperWidth: 0.5,
        holdingObjectId: null,
    });

    // Robot speed multiplier (0.5 = slow, 1 = normal, 2 = fast)
    const [robotSpeed, setRobotSpeed] = useState(1.0);

    const robotStateRef = useRef(robotState);
    useEffect(() => { robotStateRef.current = robotState; }, [robotState]);
    const objectsRef = useRef(objects);
    useEffect(() => { objectsRef.current = objects; }, [objects]);

    // Registry of refs to read current physics positions
    const objectMeshRefs = useRef<{ [key: string]: THREE.Object3D }>({});

    // Registry of REAL-TIME physics positions (updated via subscription)
    const physicsPositions = useRef<{ [key: string]: [number, number, number] }>({});

    // Callback to capture mesh refs from children
    const handleRefRegister = (id: string, ref: THREE.Object3D | null) => {
        if (ref) {
            objectMeshRefs.current[id] = ref;
        } else {
            delete objectMeshRefs.current[id];
        }
    };

    // Callback to update physics positions from subscriptions
    const handlePositionUpdate = useCallback((id: string, position: [number, number, number]) => {
        physicsPositions.current[id] = position;
    }, []);

    // Helper to get current object position (prefers physics, falls back to state)
    const getCurrentObjectPosition = useCallback((objId: string): [number, number, number] | null => {
        // Priority 1: Physics subscription (most accurate)
        if (physicsPositions.current[objId]) {
            return physicsPositions.current[objId];
        }
        // Priority 2: Mesh ref position
        const meshRef = objectMeshRefs.current[objId];
        if (meshRef) {
            return [meshRef.position.x, meshRef.position.y, meshRef.position.z];
        }
        // Priority 3: React state
        const objState = objectsRef.current.find(o => o.id === objId);
        return objState?.position || null;
    }, []);

    // UI State
    const [prompt, setPrompt] = useState('');
    const [isProcessing, setIsProcessing] = useState(false);
    const [logs, setLogs] = useState<string[]>([]);

    // GenAI Setup
    const handleGenAI = async () => {
        if (!process.env.API_KEY) {
            alert("Missing API_KEY in environment");
            return;
        }

        setIsProcessing(true);
        setLogs(prev => [...prev, `User: ${prompt}`]);

        try {
            // Update objects state with current physics positions before sending to AI
            const currentObjects = objects.map(o => {
                // Priority: physics subscription > mesh ref > state
                const physicsPos = physicsPositions.current[o.id];
                const meshRef = objectMeshRefs.current[o.id];

                if (physicsPos) {
                    return {
                        ...o,
                        position: physicsPos,
                        rotation: meshRef ? [meshRef.rotation.x, meshRef.rotation.y, meshRef.rotation.z] as [number, number, number] : o.rotation
                    };
                } else if (meshRef) {
                    return {
                        ...o,
                        position: [meshRef.position.x, meshRef.position.y, meshRef.position.z] as [number, number, number],
                        rotation: [meshRef.rotation.x, meshRef.rotation.y, meshRef.rotation.z] as [number, number, number]
                    };
                }
                return o;
            });
            setObjects(currentObjects); // Sync

            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

            const sceneDescription = currentObjects.map(o =>
                `- ID: "${o.id}", Name: "${o.name}", Type: ${o.type}, Color: ${o.color}, Position: [${o.position.map(n => n.toFixed(2)).join(',')}]`
            ).join('\n');

            const robotDesc = `Robot Base Position: [${robotState.basePosition.map(n => n.toFixed(2)).join(',')}]. 
      Current End Effector (Hand) Target: [${robotState.targetPosition.map(n => n.toFixed(2)).join(',')}].
      Holding Object: ${robotState.holdingObjectId || 'None'}.`;

            const systemPrompt = `
      You are a robot motion planner for a 3D simulation. 
      Controls: A robotic arm mounted on a mobile base.
      
      Scene Objects:
      ${sceneDescription}
      
      Robot State:
      ${robotDesc}
      
      Instruction: "${prompt}"

      Task: Generate a JSON sequence of actions to fulfill the instruction.
      
      Supported Actions:
      1. APPROACH: { "action": "approach", "objectId": "id_string" }
         - Moves the robot base to a optimal stand-off position (approx 2.5 units) near the object.
         - Uses the shortest path from current location (prevents going to the far side of objects).
         - Use this INSTEAD of manually calculating move_base coordinates for objects.
         - IMPORTANT: Object position is resolved at execution time, so if objects moved, robot will go to their CURRENT location.

      2. MOVE_HAND: { "action": "move_hand", "target": [x, y, z] } 
         - Moves the IK target (the gripper) to ABSOLUTE coordinates.
         - Only use when you need to move to a specific fixed point that is NOT related to any object.
      
      3. MOVE_HAND_TO_OBJECT: { "action": "move_hand_to_object", "objectId": "id_string", "offset": [x, y, z] }
         - Moves the gripper to an object's CURRENT position plus an offset.
         - ALWAYS use this when moving to/near an object (e.g., to place something on/in an object).
         - The object's position is resolved at EXECUTION TIME (real-time), not from the initial scene data.
         - Example offset: [0, 1, 0] means 1 unit above the object center.
      
      4. MOVE_BASE: { "action": "move_base", "target": [x, 0, z] } 
         - Moves the entire robot base on the floor. 
         - Only use for explicit coordinates (e.g., "move to [0,0,0]").
         - If interacting with an object, use APPROACH instead.
      
      5. GRASP: { "action": "grasp", "objectId": "id_string" } 
         - Robot initiates a complex grasp sequence (Open -> Envelop -> Clamp -> Lift).
         - Just specify this action, the system handles the animation.
         - IMPORTANT: Object position is resolved at execution time.
      
      6. RELEASE: { "action": "release" } 
         - Open gripper to drop object.
      
      7. DELAY: { "action": "delay", "ms": number }

      Rules:
      - To pick up an object: 
         a. APPROACH object (uses real-time position).
         b. GRASP (uses real-time position).
         c. MOVE_HAND up to lift (use relative offset like current + [0, 2, 0]).
      - To place on/in another object: 
         a. APPROACH destination object (uses real-time position).
         b. MOVE_HAND_TO_OBJECT to destination with offset (e.g., {objectId: "fence_id", offset: [0, 0.5, 0]} for above center).
         c. RELEASE.
         d. MOVE_HAND up to clear (can use MOVE_HAND with absolute coords or relative).
      - IMPORTANT: For continuous operations (pick A then pick B), object positions may change. 
        The system resolves positions at EXECUTION TIME for approach/grasp/move_hand_to_object.
      - When using MOVE_BASE or APPROACH, the robot carries its arm automatically.
      - Return ONLY raw JSON. No markdown.
      `;

            const result = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: systemPrompt,
                config: { responseMimeType: 'application/json' }
            });

            const responseText = result.text;
            if (!responseText) {
                throw new Error("Empty response from AI");
            }
            console.log("AI Response:", responseText);
            const plan = JSON.parse(responseText);

            if (Array.isArray(plan)) {
                await executePlan(plan);
            } else if (plan.steps) {
                await executePlan(plan.steps);
            } else {
                throw new Error("Invalid plan format");
            }

        } catch (e: any) {
            console.error(e);
            setLogs(prev => [...prev, `Error: ${e.message}`]);
        } finally {
            setIsProcessing(false);
        }
    };

    const executePlan = async (steps: any[]) => {
        setLogs(prev => [...prev, `Executing ${steps.length} steps...`]);

        // Helper to calculate frames based on robot speed
        const getFrameCount = (baseFrames: number) => Math.max(10, Math.round(baseFrames / robotSpeed));

        for (const rawStep of steps) {
            const step = { ...rawStep };
            console.log("Executing step:", step);

            // --- INTERCEPT APPROACH ACTION ---
            if (step.action === 'approach') {
                // Get latest position from physics subscription (most accurate)
                const physicsPos = physicsPositions.current[step.objectId];
                const objRef = objectMeshRefs.current[step.objectId];
                const objPos = physicsPos ||
                    (objRef ? [objRef.position.x, objRef.position.y, objRef.position.z] as [number, number, number] : null) ||
                    objectsRef.current.find(o => o.id === step.objectId)?.position;

                if (objPos) {
                    const currentBase = robotStateRef.current.basePosition;
                    const dx = objPos[0] - currentBase[0];
                    const dz = objPos[2] - currentBase[2];
                    const dist = Math.sqrt(dx * dx + dz * dz);

                    const standOffDist = 2.5;

                    setLogs(prev => [...prev, `Approaching object at [${objPos[0].toFixed(2)}, ${objPos[1].toFixed(2)}, ${objPos[2].toFixed(2)}]...`]);

                    if (dist > 0.1) {
                        const nx = dx / dist;
                        const nz = dz / dist;
                        const tx = objPos[0] - nx * standOffDist;
                        const tz = objPos[2] - nz * standOffDist;

                        step.action = 'move_base';
                        step.target = [tx, 0, tz];
                    } else {
                        step.action = 'move_base';
                        step.target = [objPos[0] - 2.5, 0, objPos[2]];
                    }
                } else {
                    setLogs(prev => [...prev, `Error: Cannot find position for object ${step.objectId}`]);
                    continue;
                }
            }

            if (step.action === 'move' || step.action === 'move_hand') {
                if (!Array.isArray(step.target) || step.target.length < 3 || step.target.some((n: any) => typeof n !== 'number' || isNaN(n))) {
                    console.error("Invalid move target:", step.target);
                    continue;
                }

                const [tx, ty, tz] = step.target;
                const start = [...robotStateRef.current.targetPosition];
                const frames = getFrameCount(60);

                for (let i = 1; i <= frames; i++) {
                    const t = i / frames;
                    const cx = start[0] + (tx - start[0]) * t;
                    const cy = start[1] + (ty - start[1]) * t;
                    const cz = start[2] + (tz - start[2]) * t;

                    setRobotState(prev => ({ ...prev, targetPosition: [cx, cy, cz] as [number, number, number] }));
                    await new Promise(r => requestAnimationFrame(r));
                }
                setRobotState(prev => ({ ...prev, targetPosition: [tx, ty, tz] as [number, number, number] }));
            }

            // --- HANDLE MOVE_HAND_TO_OBJECT (Dynamic position resolution) ---
            if (step.action === 'move_hand_to_object') {
                const objId = step.objectId;
                const offset = Array.isArray(step.offset) ? step.offset : [0, 0, 0];

                // Get CURRENT position from physics subscription (most accurate)
                const physicsPos = physicsPositions.current[objId];
                const objRef = objectMeshRefs.current[objId];
                const objState = objectsRef.current.find(o => o.id === objId);

                // Priority: physics subscription > mesh ref > state
                const currentPos = physicsPos ||
                    (objRef ? [objRef.position.x, objRef.position.y, objRef.position.z] as [number, number, number] : null) ||
                    objState?.position;

                if (currentPos && objState) {
                    let tx = currentPos[0] + (offset[0] || 0);
                    let ty = currentPos[1] + (offset[1] || 0);
                    let tz = currentPos[2] + (offset[2] || 0);

                    // AUTO-CALCULATE safe stacking height if holding an object
                    const heldId = robotStateRef.current.holdingObjectId;
                    if (heldId) {
                        const heldObj = objectsRef.current.find(o => o.id === heldId);
                        if (heldObj) {
                            // Calculate heights
                            const targetHalfHeight = objState.type === 'sphere'
                                ? 0.5 * objState.scale[0]
                                : 0.5 * objState.scale[1];
                            const heldHalfHeight = heldObj.type === 'sphere'
                                ? 0.5 * heldObj.scale[0]
                                : 0.5 * heldObj.scale[1];

                            // Calculate safe placement height:
                            // Target object top + held object half height + margin
                            const targetTopY = currentPos[1] + targetHalfHeight;
                            const safeY = targetTopY + heldHalfHeight + 0.1; // 10cm margin

                            // If offset Y would cause interpenetration, override with safe Y
                            if (ty < safeY) {
                                setLogs(prev => [...prev, `Auto-adjusting height for safe placement: ${ty.toFixed(2)} -> ${safeY.toFixed(2)}`]);
                                ty = safeY;
                            }
                        }
                    }

                    setLogs(prev => [...prev, `Moving hand to object ${objState?.name || objId} at [${tx.toFixed(2)}, ${ty.toFixed(2)}, ${tz.toFixed(2)}]...`]);

                    const start = [...robotStateRef.current.targetPosition];
                    const frames = getFrameCount(60);

                    for (let i = 1; i <= frames; i++) {
                        const t = i / frames;
                        const smoothT = t * t * (3 - 2 * t); // Smooth easing
                        const cx = start[0] + (tx - start[0]) * smoothT;
                        const cy = start[1] + (ty - start[1]) * smoothT;
                        const cz = start[2] + (tz - start[2]) * smoothT;

                        setRobotState(prev => ({ ...prev, targetPosition: [cx, cy, cz] as [number, number, number] }));
                        await new Promise(r => requestAnimationFrame(r));
                    }
                    setRobotState(prev => ({ ...prev, targetPosition: [tx, ty, tz] as [number, number, number] }));
                } else {
                    setLogs(prev => [...prev, `Error: Object ${objId} not found for move_hand_to_object`]);
                    console.error("Object not found:", objId);
                }
            }

            if (step.action === 'move_base') {
                if (!Array.isArray(step.target) || step.target.length < 3) continue;

                const [tx, , tz] = step.target;
                const currentBase = robotStateRef.current.basePosition;
                const dx = tx - currentBase[0];
                const dz = tz - currentBase[2];
                const dist = Math.sqrt(dx * dx + dz * dz);

                if (dist > 0.2) {
                    setLogs(prev => [...prev, `Orienting...`]);

                    const angle = Math.atan2(dx, dz);
                    const armDist = 2.5;
                    const armHeight = Math.max(2.0, robotStateRef.current.targetPosition[1]);

                    const targetOrientPos = [
                        currentBase[0] + Math.sin(angle) * armDist,
                        armHeight,
                        currentBase[2] + Math.cos(angle) * armDist
                    ];

                    const startHand = [...robotStateRef.current.targetPosition];
                    const orientFrames = getFrameCount(40);

                    for (let i = 1; i <= orientFrames; i++) {
                        const t = 1 - Math.pow(1 - i / orientFrames, 3);

                        const cx = startHand[0] + (targetOrientPos[0] - startHand[0]) * t;
                        const cy = startHand[1] + (targetOrientPos[1] - startHand[1]) * t;
                        const cz = startHand[2] + (targetOrientPos[2] - startHand[2]) * t;

                        setRobotState(prev => ({ ...prev, targetPosition: [cx, cy, cz] as [number, number, number] }));
                        await new Promise(r => requestAnimationFrame(r));
                    }
                }

                const startBase = [...robotStateRef.current.basePosition];
                const startHand = [...robotStateRef.current.targetPosition];
                const frames = getFrameCount(90);

                setLogs(prev => [...prev, `Moving base...`]);

                for (let i = 1; i <= frames; i++) {
                    const t = i / frames;
                    const smoothT = t * t * (3 - 2 * t);

                    const cx = startBase[0] + (tx - startBase[0]) * smoothT;
                    const cz = startBase[2] + (tz - startBase[2]) * smoothT;
                    const dx = cx - startBase[0];
                    const dz = cz - startBase[2];

                    const hx = startHand[0] + dx;
                    const hz = startHand[2] + dz;

                    setRobotState(prev => ({
                        ...prev,
                        basePosition: [cx, 0, cz] as [number, number, number],
                        targetPosition: [hx, startHand[1], hz] as [number, number, number]
                    }));
                    await new Promise(r => requestAnimationFrame(r));
                }
            }

            if (step.action === 'grasp') {
                setLogs(prev => [...prev, `Grasping sequence...`]);
                const objId = step.objectId;

                // Get position from physics subscription (most accurate)
                const physicsPos = physicsPositions.current[objId];
                const objRef = objectMeshRefs.current[objId];
                const objState = objectsRef.current.find(o => o.id === objId);

                // Priority: physics subscription > mesh ref
                const currentPos = physicsPos ||
                    (objRef ? [objRef.position.x, objRef.position.y, objRef.position.z] as [number, number, number] : null);

                if (currentPos && objState) {
                    // Use exact physics position for targeting
                    const targetX = currentPos[0];
                    const targetY = currentPos[1]; // Envelop CENTER of object
                    const targetZ = currentPos[2];

                    setLogs(prev => [...prev, `Target position: [${targetX.toFixed(2)}, ${targetY.toFixed(2)}, ${targetZ.toFixed(2)}]`]);

                    const objWidth = objState.scale[0];
                    const openWidth = objWidth + 0.6; // Extra wide
                    const hoverY = targetY + objState.scale[1] + 1.5; // High hover

                    // --- PHASE 1: OPEN & HOVER ---
                    setLogs(prev => [...prev, `Opening & Hovering...`]);
                    const startHand = [...robotStateRef.current.targetPosition];
                    const frames = getFrameCount(40);
                    for (let i = 1; i <= frames; i++) {
                        const t = i / frames;
                        const cx = startHand[0] + (targetX - startHand[0]) * t;
                        const cy = startHand[1] + (hoverY - startHand[1]) * t;
                        const cz = startHand[2] + (targetZ - startHand[2]) * t;

                        // Gradually open gripper
                        const currentWidth = robotStateRef.current.gripperWidth;
                        const w = currentWidth + (openWidth - currentWidth) * (t * 0.5); // Open half way during move

                        setRobotState(prev => ({
                            ...prev,
                            targetPosition: [cx, cy, cz] as [number, number, number],
                            gripperWidth: w
                        }));
                        await new Promise(r => requestAnimationFrame(r));
                    }
                    // Ensure fully open
                    setRobotState(prev => ({ ...prev, gripperWidth: openWidth }));
                    await new Promise(r => setTimeout(r, 100));

                    // --- PHASE 2: DESCEND (ENVELOP) ---
                    setLogs(prev => [...prev, `Descending to envelop...`]);
                    const descendFrames = getFrameCount(60); // Slow descent
                    for (let i = 1; i <= descendFrames; i++) {
                        const t = i / descendFrames;
                        const cy = hoverY + (targetY - hoverY) * t;
                        setRobotState(prev => ({ ...prev, targetPosition: [targetX, cy, targetZ] as [number, number, number] }));
                        await new Promise(r => requestAnimationFrame(r));
                    }

                    // CRITICAL: Force exact sync to object center before locking
                    setRobotState(prev => ({ ...prev, targetPosition: [targetX, targetY, targetZ] as [number, number, number] }));
                    await new Promise(r => setTimeout(r, 200));

                    // --- PHASE 3: CLAMP ---
                    setLogs(prev => [...prev, `Clamping...`]);
                    const targetWidth = objWidth - 0.1; // Squeeze slightly
                    const clampFrames = getFrameCount(30);
                    const startWidth = robotStateRef.current.gripperWidth;
                    for (let i = 1; i <= clampFrames; i++) {
                        const t = i / clampFrames;
                        setRobotState(prev => ({ ...prev, gripperWidth: startWidth + (targetWidth - startWidth) * t }));
                        await new Promise(r => requestAnimationFrame(r));
                    }
                    await new Promise(r => setTimeout(r, 200));

                    // --- PHASE 4: LATCH ---
                    setRobotState(prev => ({ ...prev, holdingObjectId: step.objectId }));
                    setLogs(prev => [...prev, `Latched.`]);
                } else {
                    setLogs(prev => [...prev, `Error: Object ${objId} not found/synced`]);
                    console.error("Position not found for", objId, "physicsPos:", physicsPos, "objRef:", objRef);
                }
            }

            if (step.action === 'release') {
                setLogs(prev => [...prev, `Releasing...`]);
                const heldId = robotStateRef.current.holdingObjectId;
                const currentPos = robotStateRef.current.targetPosition;

                if (!heldId) {
                    setLogs(prev => [...prev, `No object held to release.`]);
                    continue;
                }

                const heldObj = objectsRef.current.find(o => o.id === heldId);
                if (!heldObj) {
                    setRobotState(prev => ({ ...prev, holdingObjectId: null }));
                    continue;
                }

                // Calculate held object's half-height for proper placement
                const heldHalfHeight = heldObj.type === 'sphere'
                    ? 0.5 * heldObj.scale[0]
                    : 0.5 * heldObj.scale[1];

                // Find objects below current position (potential stacking targets)
                const dropX = currentPos[0];
                const dropZ = currentPos[2];
                const searchRadius = 1.5; // Check for objects within this XZ radius

                let targetDropY = 0; // Default: drop to ground
                let droppingOnto = "ground";

                for (const obj of objectsRef.current) {
                    if (obj.id === heldId) continue;

                    // Get real-time position of this object
                    const objPos = physicsPositions.current[obj.id] || obj.position;

                    // Check if object is within XZ range
                    const dx = dropX - objPos[0];
                    const dz = dropZ - objPos[2];
                    const distXZ = Math.sqrt(dx * dx + dz * dz);

                    if (distXZ < searchRadius) {
                        // Calculate top surface of this object
                        const objHalfHeight = obj.type === 'sphere'
                            ? 0.5 * obj.scale[0]
                            : 0.5 * obj.scale[1];
                        const objTopY = objPos[1] + objHalfHeight;

                        // Check if this object is below our drop point
                        if (objTopY < currentPos[1] + heldHalfHeight && objTopY > targetDropY) {
                            targetDropY = objTopY;
                            droppingOnto = obj.name;
                        }
                    }
                }

                // Calculate safe release height (object bottom sits on target surface + small margin)
                const safeReleaseY = targetDropY + heldHalfHeight + 0.05; // 5cm margin to prevent interpenetration

                setLogs(prev => [...prev, `Positioning for release onto ${droppingOnto}...`]);

                // --- PHASE 1: Move to safe release position ---
                const startHand = [...robotStateRef.current.targetPosition];
                const moveFrames = getFrameCount(40);

                for (let i = 1; i <= moveFrames; i++) {
                    const t = i / moveFrames;
                    const smoothT = t * t * (3 - 2 * t); // Smooth easing

                    // Smoothly lower to safe release height
                    const cy = startHand[1] + (safeReleaseY - startHand[1]) * smoothT;

                    setRobotState(prev => ({
                        ...prev,
                        targetPosition: [dropX, cy, dropZ] as [number, number, number]
                    }));
                    await new Promise(r => requestAnimationFrame(r));
                }

                // Ensure exact position
                setRobotState(prev => ({
                    ...prev,
                    targetPosition: [dropX, safeReleaseY, dropZ] as [number, number, number]
                }));
                await new Promise(r => setTimeout(r, 100));

                // --- PHASE 2: Unlatch (detach physics) ---
                setRobotState(prev => ({ ...prev, holdingObjectId: null }));

                // --- PHASE 3: Open Gripper Gently ---
                setLogs(prev => [...prev, `Opening gripper...`]);
                const openWidth = 1.5;
                const frames = getFrameCount(25);
                const startWidth = robotStateRef.current.gripperWidth;
                for (let i = 1; i <= frames; i++) {
                    const t = i / frames;
                    setRobotState(prev => ({ ...prev, gripperWidth: startWidth + (openWidth - startWidth) * t }));
                    await new Promise(r => requestAnimationFrame(r));
                }

                // --- PHASE 4: Retract hand upward to clear object ---
                setLogs(prev => [...prev, `Retracting...`]);
                const retractFrames = getFrameCount(30);
                const retractHeight = safeReleaseY + heldHalfHeight + 1.5; // Clear the object + extra

                for (let i = 1; i <= retractFrames; i++) {
                    const t = i / retractFrames;
                    const cy = safeReleaseY + (retractHeight - safeReleaseY) * t;
                    setRobotState(prev => ({ ...prev, targetPosition: [dropX, cy, dropZ] as [number, number, number] }));
                    await new Promise(r => requestAnimationFrame(r));
                }

                // --- PHASE 5: Wait for physics to stabilize ---
                await new Promise(r => setTimeout(r, 300));

                // Update React state with final physics position
                const physicsPos = physicsPositions.current[heldId];
                const objRef = objectMeshRefs.current[heldId];
                const finalPos = physicsPos ||
                    (objRef ? [objRef.position.x, objRef.position.y, objRef.position.z] as [number, number, number] : null) ||
                    [dropX, safeReleaseY, dropZ] as [number, number, number];

                setObjects(prev => prev.map(o => {
                    if (o.id === heldId) {
                        return { ...o, position: finalPos };
                    }
                    return o;
                }));
                setLogs(prev => [...prev, `Object released at [${finalPos.map(n => n.toFixed(2)).join(', ')}]`]);
            }

            if (step.action === 'delay') {
                await new Promise(r => setTimeout(r, step.ms || 500));
            }
        }
        setLogs(prev => [...prev, `Plan complete.`]);
    };

    const addObject = () => {
        const types: ObjectType[] = ['cube', 'sphere', 'cylinder', 'fence'];
        const materials: MaterialType[] = ['metal', 'wood', 'glass', 'plastic', 'rubber', 'cardboard'];
        const type = types[Math.floor(Math.random() * types.length)];
        const material = materials[Math.floor(Math.random() * materials.length)];
        const matProps = MATERIAL_PROPERTIES[material];

        const newObj: WorldObject = {
            id: uuidv4(),
            type,
            name: `${matProps.displayName} ${type.charAt(0).toUpperCase() + type.slice(1)} ${objects.length + 1}`,
            position: [(Math.random() - 0.5) * 6, 4, (Math.random() - 0.5) * 6],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
            color: '#' + Math.floor(Math.random() * 16777215).toString(16),
            material
        };
        setObjects([...objects, newObj]);
    };

    const updateObject = (id: string, updates: Partial<WorldObject>) => {
        setObjects(objects.map(o => o.id === id ? { ...o, ...updates } : o));
    };

    return (
        <div className="flex h-screen w-full bg-gray-900 text-white font-sans">
            <div className="flex-1 relative">
                <Canvas shadows camera={{ position: [8, 8, 8], fov: 45 }}>
                    <color attach="background" args={['#1a1a1a']} />
                    <fog attach="fog" args={['#1a1a1a', 20, 60]} />

                    <OrbitControls makeDefault />
                    <ambientLight intensity={0.8} />
                    <directionalLight
                        position={lightConfig.position}
                        intensity={lightConfig.intensity}
                        castShadow
                        shadow-mapSize={[2048, 2048]}
                    />
                    <Grid infiniteGrid fadeDistance={30} sectionColor="#444" cellColor="#222" />

                    <Physics
                        gravity={[0, -9.81, 0]}
                        step={1 / 120}
                        iterations={40}
                        tolerance={0.0001}
                        broadphase="SAP"
                        allowSleep
                        defaultContactMaterial={{
                            friction: 0.5,
                            restitution: 0.01,
                            contactEquationStiffness: 1e8,
                            contactEquationRelaxation: 3,
                            frictionEquationStiffness: 1e8,
                            frictionEquationRelaxation: 3
                        }}
                    >
                        <Floor />

                        {objects.map(obj => (
                            <PhysicsObject
                                key={obj.id}
                                obj={obj}
                                isSelected={selectedId === obj.id}
                                isHeld={robotState.holdingObjectId === obj.id}
                                showGizmos={showGizmos}
                                gizmoMode={gizmoMode}
                                onSelect={setSelectedId}
                                onUpdate={updateObject}
                                robotTarget={robotState.targetPosition}
                                onRegister={handleRefRegister}
                                onPositionUpdate={handlePositionUpdate}
                            />
                        ))}
                    </Physics>

                    <Robot
                        basePosition={robotState.basePosition}
                        targetPosition={robotState.targetPosition}
                        gripperWidth={robotState.gripperWidth}
                        showGizmos={showGizmos}
                        onBaseMove={(newPos) => setRobotState(s => ({ ...s, basePosition: newPos }))}
                        onTargetMove={(newPos) => setRobotState(s => ({ ...s, targetPosition: newPos }))}
                    />

                </Canvas>

                {/* UI Controls Overlay */}
                <div className="absolute top-4 left-4 flex flex-col gap-4 max-h-[90vh] overflow-y-auto w-80">
                    <div className="p-4 bg-black/60 backdrop-blur-md rounded-lg border border-white/10">
                        <h1 className="text-xl font-bold mb-2 text-cyan-400">AI Robot Control</h1>
                        <div className="space-y-3">
                            <div className="flex gap-2">
                                <button onClick={addObject} className="flex-1 bg-gray-700 hover:bg-gray-600 px-3 py-1 rounded text-sm transition">
                                    + Add Object
                                </button>
                            </div>
                            <div className="border-t border-gray-700 pt-3">
                                <label className="text-xs uppercase text-gray-500 font-bold">Instruction</label>
                                <textarea
                                    className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-sm mt-1 focus:outline-none focus:border-cyan-500 transition"
                                    rows={2}
                                    placeholder="e.g., 'Move to the red cube'"
                                    value={prompt}
                                    onChange={e => setPrompt(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter' && !e.shiftKey) {
                                            e.preventDefault();
                                            handleGenAI();
                                        }
                                    }}
                                />
                                <button
                                    onClick={handleGenAI}
                                    disabled={isProcessing || !prompt}
                                    className={`w-full mt-2 py-2 rounded font-bold text-sm flex justify-center items-center gap-2 ${isProcessing ? 'bg-gray-700 text-gray-500' : 'bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500'}`}
                                >
                                    {isProcessing ? "Thinking..." : "Generate Motion"}
                                </button>
                            </div>
                        </div>
                    </div>
                    <div className="p-4 bg-black/60 backdrop-blur-md rounded-lg border border-white/10">
                        <h3 className="font-bold text-sm text-white mb-2">Scene Settings</h3>
                        <div className="flex items-center justify-between mb-3">
                            <span className="text-xs text-gray-400">Show Controls</span>
                            <input
                                type="checkbox"
                                checked={showGizmos}
                                onChange={e => setShowGizmos(e.target.checked)}
                                className="accent-cyan-500"
                            />
                        </div>

                        {/* Gizmo Mode Selector */}
                        <div className="mb-3">
                            <div className="text-xs text-gray-400 font-bold mb-2">Gizmo Mode</div>
                            <div className="flex gap-1">
                                {(['translate', 'rotate', 'scale'] as const).map(mode => (
                                    <button
                                        key={mode}
                                        onClick={() => setGizmoMode(mode)}
                                        className={`flex-1 py-1.5 text-xs rounded transition ${gizmoMode === mode
                                            ? 'bg-cyan-600 text-white'
                                            : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                                            }`}
                                    >
                                        {mode === 'translate' ? '📍 Move' : mode === 'rotate' ? '🔄 Rotate' : '📐 Scale'}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="space-y-2">
                            {/* Robot Speed */}
                            <div className="text-xs text-gray-400 font-bold">Robot Speed</div>
                            <div className="flex items-center gap-2">
                                <input
                                    type="range" min="0.25" max="3" step="0.25"
                                    value={robotSpeed}
                                    onChange={e => setRobotSpeed(parseFloat(e.target.value))}
                                    className="flex-1 accent-cyan-500 h-1 bg-gray-700 rounded-lg appearance-none"
                                />
                                <span className="text-cyan-400 font-mono text-xs w-10 text-right">{robotSpeed.toFixed(2)}x</span>
                            </div>

                            <div className="text-xs text-gray-400 font-bold mt-3">Light Intensity</div>
                            <input
                                type="range" min="0" max="2" step="0.1"
                                value={lightConfig.intensity}
                                onChange={e => setLightConfig(prev => ({ ...prev, intensity: parseFloat(e.target.value) }))}
                                className="w-full accent-cyan-500 h-1 bg-gray-700 rounded-lg appearance-none"
                            />
                            <div className="text-xs text-gray-400 font-bold mt-2">Light Position (X, Y, Z)</div>
                            <div className="grid grid-cols-3 gap-2">
                                {['x', 'y', 'z'].map((axis, i) => (
                                    <div key={axis}>
                                        <label className="text-[10px] text-gray-500 uppercase block text-center">{axis}</label>
                                        <input
                                            type="range"
                                            min={axis === 'y' ? 1 : -20}
                                            max={20}
                                            step="1"
                                            value={lightConfig.position[i]}
                                            onChange={e => {
                                                const newPos = [...lightConfig.position] as [number, number, number];
                                                newPos[i] = parseFloat(e.target.value);
                                                setLightConfig(prev => ({ ...prev, position: newPos }));
                                            }}
                                            className="w-full accent-cyan-500 h-1 bg-gray-700 rounded-lg appearance-none"
                                        />
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>

                {selectedId && (() => {
                    const obj = objects.find(o => o.id === selectedId);
                    if (!obj) return null;
                    const mass = calculateMass(obj);
                    const matProps = MATERIAL_PROPERTIES[obj.material];
                    return (
                        <div className="absolute top-4 right-4 p-4 bg-black/60 backdrop-blur-md rounded-lg border border-white/10 w-72">
                            <div className="flex justify-between items-center mb-3">
                                <h3 className="font-bold text-sm text-white">📦 Object Properties</h3>
                                <button onClick={() => setSelectedId(null)} className="text-gray-400 hover:text-white text-lg">&times;</button>
                            </div>
                            <div className="space-y-3 text-sm">
                                {/* Name */}
                                <div>
                                    <label className="text-xs text-gray-400 block mb-1">Name</label>
                                    <input
                                        type="text"
                                        value={obj.name}
                                        onChange={e => updateObject(obj.id, { name: e.target.value })}
                                        className="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-sm focus:border-cyan-500 outline-none"
                                    />
                                </div>

                                {/* Material */}
                                <div>
                                    <label className="text-xs text-gray-400 block mb-1">Material</label>
                                    <select
                                        value={obj.material}
                                        onChange={e => updateObject(obj.id, { material: e.target.value as MaterialType })}
                                        className="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-sm focus:border-cyan-500 outline-none"
                                    >
                                        {(Object.keys(MATERIAL_PROPERTIES) as MaterialType[]).map(mat => (
                                            <option key={mat} value={mat}>{MATERIAL_PROPERTIES[mat].displayName}</option>
                                        ))}
                                    </select>
                                </div>

                                {/* Weight */}
                                <div className="bg-gray-800/50 rounded p-2">
                                    <div className="flex justify-between items-center">
                                        <span className="text-xs text-gray-400">Weight</span>
                                        <span className="text-cyan-400 font-mono">{mass.toFixed(2)} kg</span>
                                    </div>
                                    <div className="flex justify-between items-center mt-1">
                                        <span className="text-xs text-gray-500">Density: {matProps.density} kg/m³</span>
                                    </div>
                                </div>

                                {/* Color */}
                                <div>
                                    <label className="text-xs text-gray-400 block mb-1">Color</label>
                                    <div className="flex gap-2 flex-wrap">
                                        {['#ef4444', '#3b82f6', '#22c55e', '#eab308', '#a855f7', '#ec4899', '#6B7280', '#8B4513', '#87CEEB'].map(c => (
                                            <button
                                                key={c}
                                                className={`w-6 h-6 rounded-full border-2 ${obj.color === c ? 'border-white' : 'border-transparent'} hover:scale-110 transition`}
                                                style={{ backgroundColor: c }}
                                                onClick={() => updateObject(obj.id, { color: c })}
                                            />
                                        ))}
                                    </div>
                                </div>

                                {/* Global Scale */}
                                <div>
                                    <label className="text-xs text-gray-400 block mb-1">Global Scale</label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="range"
                                            min="0.2" max="3" step="0.1"
                                            value={Math.max(obj.scale[0], obj.scale[1], obj.scale[2])}
                                            onChange={(e) => {
                                                const val = parseFloat(e.target.value);
                                                updateObject(obj.id, { scale: [val, val, val] });
                                            }}
                                            className="flex-1 accent-cyan-500 h-1 bg-gray-700 rounded-lg appearance-none"
                                        />
                                        <span className="text-cyan-400 font-mono text-xs w-10 text-right">
                                            {Math.max(obj.scale[0], obj.scale[1], obj.scale[2]).toFixed(1)}x
                                        </span>
                                    </div>
                                </div>

                                {/* Scale XYZ */}
                                <div>
                                    <label className="text-xs text-gray-400 block mb-1">Scale (X, Y, Z)</label>
                                    <div className="flex gap-2">
                                        {[0, 1, 2].map((axisIndex) => (
                                            <div key={axisIndex} className="flex flex-col items-center w-full">
                                                <label className="text-[10px] text-gray-600 mb-0.5">
                                                    {axisIndex === 0 ? 'X' : axisIndex === 1 ? 'Y' : 'Z'}
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0.1" max="5" step="0.1"
                                                    value={obj.scale[axisIndex]}
                                                    onChange={(e) => {
                                                        const val = parseFloat(e.target.value);
                                                        if (isNaN(val)) return;
                                                        const newScale = [...obj.scale] as [number, number, number];
                                                        newScale[axisIndex] = val;
                                                        updateObject(obj.id, { scale: newScale });
                                                    }}
                                                    className="w-full bg-gray-800 border border-gray-600 rounded px-1 py-1 text-center text-xs focus:border-cyan-500 outline-none"
                                                />
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* Actions */}
                                <div className="pt-2 border-t border-gray-700 flex gap-2">
                                    <button
                                        className="flex-1 py-1 text-xs bg-gray-700 hover:bg-gray-600 rounded"
                                        onClick={() => updateObject(obj.id, { rotation: [0, 0, 0] })}
                                    >
                                        Reset Rotation
                                    </button>
                                    <button
                                        className="flex-1 py-1 text-xs bg-red-900/50 hover:bg-red-800/50 rounded text-red-400"
                                        onClick={() => {
                                            setObjects(objects.filter(o => o.id !== obj.id));
                                            setSelectedId(null);
                                        }}
                                    >
                                        Delete
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                {/* Grasp Annotation HUD */}
                {robotState.holdingObjectId && (() => {
                    const heldObj = objects.find(o => o.id === robotState.holdingObjectId);
                    if (!heldObj) return null;
                    const mass = calculateMass(heldObj);
                    const gripForce = mass * 9.81; // N = kg * m/s²
                    const matProps = MATERIAL_PROPERTIES[heldObj.material];
                    return (
                        <div className="absolute top-4 right-4 p-3 bg-gradient-to-br from-cyan-900/80 to-blue-900/80 backdrop-blur-md rounded-lg border border-cyan-500/30 w-64">
                            <div className="flex items-center gap-2 mb-2">
                                <span className="text-lg">🤖</span>
                                <span className="font-bold text-cyan-400">Grasping Object</span>
                            </div>
                            <div className="space-y-1 text-sm">
                                <div className="flex justify-between">
                                    <span className="text-gray-300">Name:</span>
                                    <span className="text-white font-medium">{heldObj.name}</span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-gray-300">Material:</span>
                                    <span className="text-white">{matProps.displayName}</span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-gray-300">Weight:</span>
                                    <span className="text-cyan-400 font-mono">{mass.toFixed(2)} kg</span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-gray-300">Grip Force:</span>
                                    <span className="text-yellow-400 font-mono">{gripForce.toFixed(1)} N</span>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                <div className="absolute bottom-4 left-4 right-4 h-32 pointer-events-none flex flex-col justify-end">
                    <div className="bg-black/50 backdrop-blur text-xs font-mono p-2 rounded max-h-full overflow-y-auto pointer-events-auto">
                        {logs.map((log, i) => (
                            <div key={i} className="mb-0.5 border-l-2 border-cyan-500 pl-2 opacity-80">{log}</div>
                        ))}
                        {logs.length === 0 && <span className="text-gray-500">System ready. Waiting for instructions...</span>}
                    </div>
                </div>

            </div>
        </div>
    );
}
