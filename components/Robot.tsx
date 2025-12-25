import React, { useState, useEffect } from 'react';
import { TransformControls, Line } from '@react-three/drei';
import * as THREE from 'three';

// Robot Dimensions
const BASE_HEIGHT = 1.0;
const SHOULDER_HEIGHT = 0.8; // Physical height of the shoulder pivot (BASE_HEIGHT - 0.2)
const ARM_LENGTH = 2.5;
const FOREARM_LENGTH = 2.5;
const HAND_LENGTH = 1.2; // Increased length for deep grasping

interface RobotProps {
  basePosition: [number, number, number];
  targetPosition: [number, number, number];
  gripperWidth: number; // Replaces gripperOpen
  showGizmos?: boolean;
  onBaseMove: (pos: [number, number, number]) => void;
  onTargetMove: (pos: [number, number, number]) => void;
}

export default function Robot({ basePosition, targetPosition, gripperWidth, showGizmos = true, onBaseMove, onTargetMove }: RobotProps) {
  // Local state for animation smoothing of joints
  const [jointAngles, setJointAngles] = useState({ theta0: 0, theta1: 0, theta2: 0, theta3: 0 });

  // Calculate IK
  useEffect(() => {
    // Relative target from base
    const dx = targetPosition[0] - basePosition[0];
    const dy = targetPosition[1] - basePosition[1];
    const dz = targetPosition[2] - basePosition[2];

    // 1. Base Rotation (Theta 0) - Rotation around Y axis
    // Atan2(x, z) gives the angle on the ground plane relative to Z axis
    let theta0 = Math.atan2(dx, dz);

    // 2. Resolve to 2D plane (r, y)
    // r is distance on the ground plane
    const r = Math.sqrt(dx * dx + dz * dz);
    
    // y is height of the WRIST JOINT relative to the SHOULDER PIVOT.
    // The visual target is the GRIPPER TIP.
    // So if target is at Y, Wrist Joint needs to be at Y + HAND_LENGTH.
    const y = (dy + HAND_LENGTH) - SHOULDER_HEIGHT;
    
    // 3. 2-Link IK for Arm and Forearm
    // Triangle sides: r (horizontal), y (vertical) -> Hypotenuse d
    
    const d = Math.sqrt(r * r + y * y);
    
    // Clamp d to max reach
    const maxReach = ARM_LENGTH + FOREARM_LENGTH - 0.01;
    // CRITICAL FIX: Ensure clampedD is never 0 to avoid division by zero
    const clampedD = Math.max(0.01, Math.min(d, maxReach));
    
    // Angle of the hypotenuse relative to horizontal
    const alpha = Math.atan2(y, r);
    
    // Law of cosines for internal angles
    // c^2 = a^2 + b^2 - 2ab cos(C) -> Shoulder Angle Beta (internal)
    // cos(beta) = (a^2 + c^2 - b^2) / 2ac
    const cosBeta = (ARM_LENGTH * ARM_LENGTH + clampedD * clampedD - FOREARM_LENGTH * FOREARM_LENGTH) / (2 * ARM_LENGTH * clampedD);
    // Clamp cosine to [-1, 1] to avoid NaNs from floating point errors
    const beta = Math.acos(Math.max(-1, Math.min(1, cosBeta)));
    
    // Shoulder angle relative to horizon
    let theta1 = alpha + beta; 
    
    // Angle at elbow (Gamma is internal angle)
    // cos(gamma) = (a^2 + b^2 - c^2) / 2ab
    const cosGamma = (ARM_LENGTH * ARM_LENGTH + FOREARM_LENGTH * FOREARM_LENGTH - clampedD * clampedD) / (2 * ARM_LENGTH * FOREARM_LENGTH);
    const gamma = Math.acos(Math.max(-1, Math.min(1, cosGamma)));
    
    // Theta2 is deviation from straight line. 
    // If straight, gamma = PI. theta2 = 0.
    // If folded back, gamma = 0. theta2 = -PI.
    let theta2 = gamma - Math.PI; 
    
    // Wrist/Hand (Theta 3)
    // We want the hand to point down (-PI/2) globally.
    // Global Angle = theta1 + theta2 + theta3
    // -PI/2 = theta1 + theta2 + theta3
    const theta3 = -Math.PI/2 - (theta1 + theta2);

    // Update state only if values are valid numbers
    if (!isNaN(theta0) && !isNaN(theta1) && !isNaN(theta2) && !isNaN(theta3)) {
        setJointAngles({ theta0, theta1, theta2, theta3 });
    }
    
  }, [basePosition, targetPosition]);

  return (
    <>
      {/* Robot Base Control */}
      {showGizmos && (
        <TransformControls 
            position={basePosition} 
            mode="translate"
            showY={false}
            onObjectChange={(e) => {
                // @ts-ignore
                const p = e.target.object.position;
                onBaseMove([p.x, 0, p.z]);
            }}
        >
            <group>
                <mesh visible={false}>
                    <cylinderGeometry args={[1, 1, 0.5]} />
                </mesh>
            </group>
        </TransformControls>
      )}

      {/* IK Target Control */}
      {showGizmos && (
          <TransformControls
            position={targetPosition}
            mode="translate"
            onObjectChange={(e) => {
                // @ts-ignore
                const p = e.target.object.position;
                onTargetMove([p.x, p.y, p.z]);
            }}
          >
            <mesh>
              <sphereGeometry args={[0.15, 16, 16]} />
              <meshBasicMaterial color="cyan" transparent opacity={0.5} wireframe />
            </mesh>
          </TransformControls>
      )}


      {/* The Robot Mesh Hierarchy */}
      <group position={basePosition}>
        
        {/* BASE (Y-Axis Rotation) */}
        <group rotation={[0, jointAngles.theta0, 0]}>
            <mesh position={[0, BASE_HEIGHT/2, 0]} castShadow receiveShadow>
                <cylinderGeometry args={[0.6, 0.8, BASE_HEIGHT, 32]} />
                <meshStandardMaterial color="#333" />
            </mesh>
            <mesh position={[0, BASE_HEIGHT/2, 0.5]} castShadow>
               <boxGeometry args={[0.4, 0.4, 0.4]} />
               <meshStandardMaterial color="#444" />
            </mesh>
            
            {/* SHOULDER JOINT */}
            <group position={[0, SHOULDER_HEIGHT, 0]}>
                <mesh rotation={[0,0,Math.PI/2]}>
                    <cylinderGeometry args={[0.3, 0.3, 1.2, 16]} />
                    <meshStandardMaterial color="#555" />
                </mesh>

                {/* ARM */}
                <group rotation={[Math.PI/2 - jointAngles.theta1, 0, 0]}>
                    
                    {/* The Arm Segment */}
                    <mesh position={[0, ARM_LENGTH/2, 0]} castShadow>
                        <boxGeometry args={[0.4, ARM_LENGTH, 0.4]} />
                        <meshStandardMaterial color="#E0E0E0" />
                    </mesh>

                    {/* ELBOW JOINT */}
                    <group position={[0, ARM_LENGTH, 0]}>
                         <mesh rotation={[0,0,Math.PI/2]}>
                            <cylinderGeometry args={[0.25, 0.25, 1.1, 16]} />
                            <meshStandardMaterial color="#555" />
                         </mesh>

                        {/* FOREARM */}
                        <group rotation={[-jointAngles.theta2, 0, 0]}>
                             <mesh position={[0, FOREARM_LENGTH/2, 0]} castShadow>
                                <boxGeometry args={[0.3, FOREARM_LENGTH, 0.3]} />
                                <meshStandardMaterial color="#F5F5F5" />
                             </mesh>
                             
                             {/* WRIST / END EFFECTOR */}
                             <group position={[0, FOREARM_LENGTH, 0]}>
                                 <group rotation={[-jointAngles.theta3, 0, 0]}>
                                    
                                    {/* Wrist Hub */}
                                    <mesh position={[0, 0.15, 0]}>
                                        <cylinderGeometry args={[0.3, 0.25, 0.3]} />
                                        <meshStandardMaterial color="#222" />
                                    </mesh>
                                    
                                    {/* INDUSTRIAL GRIPPER ASSEMBLY */}
                                    <group position={[0, 0.3, 0]}>
                                        {/* Rail/Base for fingers */}
                                        <mesh position={[0, 0, 0]}>
                                            <boxGeometry args={[Math.max(1.0, gripperWidth + 0.4), 0.1, 0.3]} />
                                            <meshStandardMaterial color="#444" />
                                        </mesh>

                                        {/* Left Finger */}
                                        <group position={[-gripperWidth/2 - 0.05, 0.5, 0]}>
                                            <mesh position={[0, 0, 0]}>
                                                 <boxGeometry args={[0.1, 1.0, 0.2]} />
                                                 <meshStandardMaterial color="#111" />
                                            </mesh>
                                            {/* Finger Pad */}
                                            <mesh position={[0.06, 0.3, 0]}>
                                                 <boxGeometry args={[0.02, 0.4, 0.15]} />
                                                 <meshStandardMaterial color="#ef4444" />
                                            </mesh>
                                        </group>

                                        {/* Right Finger */}
                                        <group position={[gripperWidth/2 + 0.05, 0.5, 0]}>
                                            <mesh position={[0, 0, 0]}>
                                                 <boxGeometry args={[0.1, 1.0, 0.2]} />
                                                 <meshStandardMaterial color="#111" />
                                            </mesh>
                                            {/* Finger Pad */}
                                            <mesh position={[-0.06, 0.3, 0]}>
                                                 <boxGeometry args={[0.02, 0.4, 0.15]} />
                                                 <meshStandardMaterial color="#ef4444" />
                                            </mesh>
                                        </group>

                                    </group>
                                 </group>
                             </group>
                        </group>
                    </group>
                </group>
            </group>
        </group>
      </group>
      
      {/* Visual Line from Base to Target */}
      <Line 
        points={[basePosition, targetPosition]} 
        color="#333" 
        lineWidth={1} 
        dashed 
        dashScale={2} 
        gapSize={1} 
        opacity={0.5} 
        transparent 
      />
    </>
  );
}