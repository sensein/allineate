// Minimal command-line driver for CBS Tools volumetric layering (Waehnert et al. 2014), the Java class behind
// nighres.laminar.volumetric_layering. It replaces nighres's JCC wrapper, so only a JDK is needed.
//
// Usage: java -cp <cbstools classes and jars>:. LayeringDriver nx ny nz rx ry rz inner.f32 outer.f32 out_depth.f32
//            [layers] [method] [curv_scale]
// Inputs are raw little-endian float32 signed distances (negative inside), x fastest (Fortran order), as nighres
// passes them. method: volume-preserving (default) or distance-preserving.
import java.io.*;
import java.nio.*;
import java.nio.file.*;
import de.mpg.cbs.core.laminar.LaminarVolumetricLayering;

public class LayeringDriver {
    static float[] read(String p, int n) throws IOException {
        ByteBuffer b = ByteBuffer.wrap(Files.readAllBytes(Paths.get(p))).order(ByteOrder.LITTLE_ENDIAN);
        float[] a = new float[n];
        b.asFloatBuffer().get(a);
        return a;
    }

    public static void main(String[] args) throws IOException {
        int nx = Integer.parseInt(args[0]), ny = Integer.parseInt(args[1]), nz = Integer.parseInt(args[2]);
        float rx = Float.parseFloat(args[3]), ry = Float.parseFloat(args[4]), rz = Float.parseFloat(args[5]);
        int n = nx * ny * nz;
        LaminarVolumetricLayering lam = new LaminarVolumetricLayering();
        lam.setDimensions(nx, ny, nz);
        lam.setResolutions(rx, ry, rz);
        lam.setInnerDistanceImage(read(args[6], n));
        lam.setOuterDistanceImage(read(args[7], n));
        lam.setNumberOfLayers(args.length > 9 ? Integer.parseInt(args[9]) : 4);
        lam.setLayeringMethod(args.length > 10 ? args[10] : "volume-preserving");
        lam.setCurvatureApproximationScale(args.length > 11 ? Integer.parseInt(args[11]) : 3);
        lam.setLayeringDirection("outward");
        lam.setTopology("no");
        lam.execute();
        float[] d = lam.getContinuousDepthMeasurement();
        ByteBuffer o = ByteBuffer.allocate(4 * n).order(ByteOrder.LITTLE_ENDIAN);
        o.asFloatBuffer().put(d);
        Files.write(Paths.get(args[8]), o.array());
    }
}
