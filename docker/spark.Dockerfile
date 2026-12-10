FROM apache/spark:4.0.1-python3
USER root
ARG KAFKA_PACKAGE=org.apache.spark:spark-sql-kafka-0-10_2.13:4.0.1
# Resolve the Kafka connector once at build time and bake the jars into the image.
RUN echo "" > /tmp/noop.py \
    && /opt/spark/bin/spark-submit --conf spark.jars.ivy=/tmp/ivy --packages ${KAFKA_PACKAGE} /tmp/noop.py \
    && cp /tmp/ivy/jars/*.jar /opt/spark/jars/ && rm -rf /tmp/ivy /tmp/noop.py
RUN pip install --no-cache-dir redis==7.1.0 numpy==2.2.6 pandas==2.3.3
COPY src /opt/app/src
ENV PYTHONPATH=/opt/app/src
RUN mkdir -p /checkpoints && chown spark /checkpoints
USER spark
CMD ["/opt/spark/bin/spark-submit", "--master", "local[*]", "--conf", "spark.driver.memory=1g", \
     "--conf", "spark.sql.streaming.stateStore.providerClass=org.apache.spark.sql.execution.streaming.state.RocksDBStateStoreProvider", \
     "/opt/app/src/fraud/streaming/feature_job.py"]
